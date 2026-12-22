#!/usr/bin/env python3
"""Storm tops from weather satellites and lightning, now, for the page.

    python tools/satellite.py OUT_DIR

Reads, from NOAA's open data on AWS (no account):
  - the 10.4 um infrared image (brightness temperature of the cloud tops) of Himawari-9
    (140.7E; noaa-himawari9, AHI-L2-FLDK-ISatSS band 13, 88 tiles, about 23 MB),
    GOES-19 (75W) and GOES-18 (137W) (ABI-L2-CMIPF band 13, about 24 MB each);
  - lightning flashes of the last 30 minutes from the GOES-19 and GOES-18 lightning mappers
    (GLM-L2-LCFA, one small file per 20 s). Himawari has no lightning mapper, so there is
    none over Asia and Australia.
Europe, Africa, the Middle East and India (Meteosat's view, not on AWS) are not covered.

Writes OUT_DIR/now.png, 720 x 360 (0.5 degree cells from 90N and 180W): red = the
coldest cloud top in the cell in kelvin - 150 where it is colder than TOP_K (else 0),
green = lightning flashes in the cell (up to 255); and OUT_DIR/index.json with the
times. Needs numpy, h5py and pillow.
"""
import json
import os
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import gtg_route as g  # noqa: E402  (its http_get tries again)

TOP_K = 225.0            # cloud tops colder than this (-48 C) are kept: the tops of storms (high cirrus alone is mostly warmer)
STEP = 0.5
NX, NY = int(360 / STEP), int(180 / STEP)
MAX_ZEN = 75.0           # pixels seen this far off the satellite's nadir are too slanted to use


def http(url, timeout=120):
    return g.http_get(url, timeout=timeout, tries=3)


def many(urls):
    """The files of many addresses, in order, several at once (None where one didn't load)."""
    def one(u):
        try:
            return http(u)
        except Exception:
            return None
    with ThreadPoolExecutor(8) as ex:
        yield from ex.map(one, urls)


def keys(bucket, prefix):
    import re
    out, after = [], ""
    while True:
        x = http(f"https://{bucket}.s3.amazonaws.com/?list-type=2&prefix={prefix}" + (f"&start-after={after}" if after else "")).decode()
        ks = re.findall(r"<Key>([^<]+)</Key>", x)
        out += ks
        if "<IsTruncated>true" not in x or not ks:
            return out
        after = ks[-1]


def geos_latlon(x, y, lon0, h, req, rpol, sweep):
    """Scan angles (radians) to latitude and longitude (degrees) on the ellipsoid; NaN off the disc."""
    if sweep == "x":       # GOES
        dx, dy, dz = np.cos(x) * np.cos(y), -np.sin(x), np.cos(x) * np.sin(y)
    else:                  # Himawari, Meteosat
        dx, dy, dz = np.cos(x) * np.cos(y), -np.sin(x) * np.cos(y), np.sin(y)
    H = h + req
    k = (req / rpol) ** 2
    a = dx * dx + dy * dy + k * dz * dz
    b = -2 * H * dx
    c = H * H - req * req
    disc = b * b - 4 * a * c
    with np.errstate(invalid="ignore"):
        rs = (-b - np.sqrt(disc)) / (2 * a)
        sx, sy, sz = rs * dx, rs * dy, rs * dz
        lat = np.degrees(np.arctan(k * sz / np.sqrt((H - sx) ** 2 + sy ** 2)))
        lon = lon0 - np.degrees(np.arctan(sy / (H - sx)))
    lat[disc < 0] = np.nan
    return lat, lon


def to_grid(bt, lat, lon, lon0, grid):
    """Keep the coldest cold top per cell (in place)."""
    ok = np.isfinite(lat) & np.isfinite(bt) & (bt < TOP_K) & (bt > 150)
    # how far off nadir, roughly: great-circle angle from the sub-satellite point
    cosang = np.cos(np.radians(lat)) * np.cos(np.radians(lon - lon0))
    ok &= cosang > np.cos(np.radians(MAX_ZEN - 8))
    r = np.clip(((90 - lat[ok]) / STEP).astype(int), 0, NY - 1)
    c = (((lon[ok] + 180) % 360) / STEP).astype(int) % NX
    np.minimum.at(grid, r * NX + c, bt[ok])


def coarse(a, f=2, fn=np.nanmin):
    import warnings
    warnings.filterwarnings("ignore", "All-NaN slice")
    h, w = (a.shape[0] // f) * f, (a.shape[1] // f) * f
    return fn(a[:h, :w].reshape(h // f, f, w // f, f), axis=(1, 3))


def attr(o, k):
    v = o.attrs[k]
    v = v.decode() if isinstance(v, bytes) else v
    return v[0] if hasattr(v, "__len__") and not isinstance(v, str) and len(v) == 1 else v


def unsigned(d, raw):
    u = d.attrs.get("_Unsigned")
    return raw.view(np.uint16) if raw.dtype == np.int16 and u is not None and (u if isinstance(u, bytes) else bytes(str(u), "ascii")) == b"true" else raw


def scaled(d):
    raw = d[()]
    fill = d.attrs.get("_FillValue")
    bad = raw == fill[0] if fill is not None else np.zeros(raw.shape, bool)
    v = unsigned(d, raw).astype("float32") * float(attr(d, "scale_factor")) + float(attr(d, "add_offset"))
    v[bad] = np.nan
    return v


def goes(sat, now, work, grid):
    import h5py
    for back in (0, 1):
        t = now - timedelta(hours=back)
        ks = [k for k in keys(f"noaa-{sat}", f"ABI-L2-CMIPF/{t:%Y}/{t:%j}/{t:%H}/OR_ABI-L2-CMIPF-M6C13") if k.endswith(".nc")]
        if ks:
            break
    if not ks:
        raise RuntimeError("no image in the last 2 hours")
    path = os.path.join(work, sat + ".nc")
    open(path, "wb").write(http(f"https://noaa-{sat}.s3.amazonaws.com/{ks[-1]}", timeout=300))
    with h5py.File(path) as f:
        p = f["goes_imager_projection"]
        lon0, h, req, rpol = (float(attr(p, k)) for k in ("longitude_of_projection_origin", "perspective_point_height", "semi_major_axis", "semi_minor_axis"))
        bt = coarse(scaled(f["CMI"]))
        x, y = scaled(f["x"]), scaled(f["y"])
        x, y = x[: bt.shape[1] * 2].reshape(-1, 2).mean(1), y[: bt.shape[0] * 2].reshape(-1, 2).mean(1)
        stamp = attr(f, "time_coverage_start")
    os.remove(path)
    X, Y = np.meshgrid(x, y)
    lat, lon = geos_latlon(X, Y, lon0, h, req, rpol, "x")
    to_grid(bt, lat, lon, lon0, grid)
    return stamp


def himawari(now, work, grid):
    import h5py
    for back in range(1, 7):                         # the newest full set of 88 tiles
        t = now - timedelta(minutes=10 * back)
        t = t.replace(minute=t.minute - t.minute % 10)
        ks = [k for k in keys("noaa-himawari9", f"AHI-L2-FLDK-ISatSS/{t:%Y/%m/%d/%H%M}/OR_HFD-020-B12-M1C13") if k.endswith(".nc")]
        if len(ks) >= 88:
            break
    else:
        raise RuntimeError("no complete image in the last hour")
    full = np.full((5500 // 2, 5500 // 2), np.nan, "float32")
    xs = np.full(5500 // 2, np.nan)
    ys = np.full(5500 // 2, np.nan)
    path = os.path.join(work, "h9.nc")
    for body in many("https://noaa-himawari9.s3.amazonaws.com/" + k for k in ks):
        if body is None:
            continue
        with open(path, "wb") as f:
            f.write(body)
        with h5py.File(path) as f:
            r0, c0 = int(attr(f, "tile_row_offset")), int(attr(f, "tile_column_offset"))
            p = f["fixedgrid_projection"]
            geo = tuple(float(attr(p, q)) for q in ("longitude_of_projection_origin", "perspective_point_height", "semi_major", "semi_minor"))
            bt = coarse(scaled(f["Sectorized_CMI"]))
            x, y = scaled(f["x"]) * 1e-6, scaled(f["y"]) * 1e-6
            full[r0 // 2: r0 // 2 + bt.shape[0], c0 // 2: c0 // 2 + bt.shape[1]] = bt
            xs[c0 // 2: c0 // 2 + bt.shape[1]] = x[: bt.shape[1] * 2].reshape(-1, 2).mean(1)
            ys[r0 // 2: r0 // 2 + bt.shape[0]] = y[: bt.shape[0] * 2].reshape(-1, 2).mean(1)
    os.remove(path)
    X, Y = np.meshgrid(xs, ys)
    lat, lon = geos_latlon(X, Y, geo[0], geo[1], geo[2], geo[3], "y")
    to_grid(full, lat, lon, geo[0], grid)
    return t.strftime("%Y-%m-%dT%H:%MZ")


def lightning(sat, now, work, count, minutes=30):
    import h5py
    got, urls = 0, []
    for back in (0, 1):
        t = now - timedelta(hours=back)
        for k in keys(f"noaa-{sat}", f"GLM-L2-LCFA/{t:%Y}/{t:%j}/{t:%H}/"):
            s = k.split("_s")[-1][:13]                # start time YYYYjjjHHMMSS
            when = datetime.strptime(s, "%Y%j%H%M%S").replace(tzinfo=timezone.utc)
            if now - timedelta(minutes=minutes) <= when <= now:
                urls.append(f"https://noaa-{sat}.s3.amazonaws.com/{k}")
    path = os.path.join(work, "glm.nc")
    for body in many(urls):
        try:
            with open(path, "wb") as f:
                f.write(body)
            with h5py.File(path) as f:
                la, lo = f["flash_lat"][()], f["flash_lon"][()]
        except Exception:
            continue
        r = np.clip(((90 - la) / STEP).astype(int), 0, NY - 1)
        c = (((lo + 180) % 360) / STEP).astype(int) % NX
        np.add.at(count, r * NX + c, 1)
        got += 1
    return got


def main(argv):
    if len(argv) != 2:
        raise SystemExit(__doc__)
    from PIL import Image
    now = datetime.now(timezone.utc)
    grid = np.full(NX * NY, 999.0, "float32")
    count = np.zeros(NX * NY, "int32")
    done, said = {}, []
    with tempfile.TemporaryDirectory() as work:
        for name, fn in (("Himawari-9", lambda: himawari(now, work, grid)), ("GOES-19", lambda: goes("goes19", now, work, grid)), ("GOES-18", lambda: goes("goes18", now, work, grid))):
            t0 = time.time()
            try:
                done[name] = fn()
                said.append(f"{name} {done[name]} ({time.time() - t0:.0f} s)")
            except Exception as e:
                said.append(f"{name} failed: {e!r}")
        files = {}
        for sat in ("goes19", "goes18"):
            try:
                files[sat] = lightning(sat, now, work, count)
            except Exception as e:
                said.append(f"lightning {sat} failed: {e!r}")
    if not done:
        print("::warning title=Satellite::" + "; ".join(said), flush=True)
        return 1
    red = np.where(grid < TOP_K, np.clip(np.rint(grid - 150), 1, 255), 0)
    img = np.stack([red, np.clip(count, 0, 255), np.zeros_like(red)], -1).reshape(NY, NX, 3).astype("uint8")
    os.makedirs(argv[1], exist_ok=True)
    Image.fromarray(img, "RGB").save(os.path.join(argv[1], "now.png"), optimize=True)
    json.dump({"made": now.strftime("%Y-%m-%dT%H:%M:%SZ"), "images": done, "lightning_minutes": 30, "lightning_files": files,
               "step": STEP, "size": [NX, NY], "top_k": TOP_K, "k_offset": 150,
               "note": "Cloud-top temperature (10.4 um) and GOES lightning, NOAA open data on AWS."},
              open(os.path.join(argv[1], "index.json"), "w"), separators=(",", ":"))
    print(f"::notice title=Satellite::{'; '.join(said)}; cold tops in {int((red > 0).sum())} cells, {int(count.sum())} flashes in {sum(files.values())} lightning files; {os.path.getsize(os.path.join(argv[1], 'now.png')) // 1024} KB", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
