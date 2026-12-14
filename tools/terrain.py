"""Ground height for the page's terrain shading (Terrain on the map's Layers menu), from the
open terrain tiles on AWS (Mapzen/Tilezen "terrarium" PNGs: SRTM, GMTED2010, ETOPO1 and others;
https://registry.opendata.aws/terrain-tiles/). Run by the workflow; the result is kept between
runs (actions/cache keyed on this file), as the heights don't change.

    python tools/terrain.py OUT_DIR [CACHE_DIR]

The page shades the relief itself (so it can stretch it upwards), so this writes heights, not pictures:
plate carree grids in square tiles, levels as in LEVELS below. A tile is (n + 2) rows of (n + 2) heights
in units of q metres (a cell of the next tile on every side, so shading has no seams), north row first, coded
as in encode(); sea and land below sea level are 0.
terrain/index.json lists the tiles that have land:
{"v": 1, "id": build hash, "lat": 80, "levels": [{"lv", "d": tile degrees, "n": cells a side, "q", "t": ["lon_lat", ...]}]}.
Tiles are named terrain/<lv>/<lon>_<lat>.bin by their south-west corner.

The source is read at zoom 5 everywhere (to find land) and zoom 6 where there is land (about 2.4 km a
pixel at the equator); level 2 is sampled from it and level 1 is the mean of 8 x 8 level 2 cells.
TERRAIN_BOX="lon0,lon1,lat0,lat1" builds only that box (for testing).
"""
import concurrent.futures as cf
import gzip
import hashlib
import io
import json
import math
import os
import shutil
import sys
import urllib.request

import numpy as np

SRC = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
LAT = 80                       # the maps reach about this far north and south
FINE = 0.025                   # level 2 cell (degrees)
LEVELS = [  # level, cell (degrees), tile (degrees), height step (m)
    (1, 0.2, 90, 16),
    (2, FINE, 10, 5),
]


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def fetch(z, x, y):
    last = None
    for _ in range(3):
        try:
            req = urllib.request.Request(SRC.format(z=z, x=x, y=y), headers={"User-Agent": "wtd-terrain"})
            from PIL import Image
            with urllib.request.urlopen(req, timeout=60) as r:
                a = np.asarray(Image.open(io.BytesIO(r.read())).convert("RGB"), dtype=np.float32)
            return a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768
        except Exception as e:
            last = e
    raise last


def merc_y(lat, z):           # pixel row (0 at the top) of a latitude in a world of 256 * 2**z pixels
    p = np.radians(lat)
    return (1 - np.log(np.tan(p) + 1 / np.cos(p)) / math.pi) / 2 * 256 * 2 ** z


def fetch_all(z, keys, workers=16):
    out = {}
    with cf.ThreadPoolExecutor(workers) as ex:
        futs = {ex.submit(fetch, z, x, y): (x, y) for x, y in keys}
        for f in cf.as_completed(futs):
            try:
                out[futs[f]] = f.result()
            except Exception as e:
                log(f"z{z} {futs[f]}: {e}")
    return out


def sample(tiles, z, lon0, lat0, n, cell):
    """Bilinear heights at the centres of an n x n block of cells (south-west corner lon0, lat0), rows north first."""
    lats = lat0 + (n - np.arange(n) - 0.5) * cell
    lons = lon0 + (np.arange(n) + 0.5) * cell
    W = 256 * 2 ** z
    py = merc_y(lats, z) - 0.5
    px = (lons + 180) / 360 * W - 0.5
    y0 = np.floor(py).astype(int); fy = (py - y0)[:, None]
    x0 = np.floor(px).astype(int); fx = (px - x0)[None, :]

    def get(yy, xx):
        yy = np.clip(yy, 0, W - 1); xx = xx % W
        out = np.zeros((len(yy), len(xx)), np.float32)
        ty, tx = yy // 256, xx // 256
        for a in np.unique(ty):
            ri = np.where(ty == a)[0]
            for b in np.unique(tx):
                t = tiles.get((int(b), int(a)))
                if t is None:
                    continue
                ci = np.where(tx == b)[0]
                out[np.ix_(ri, ci)] = t[np.ix_(yy[ri] % 256, xx[ci] % 256)]
        return out
    v00, v01 = get(y0, x0), get(y0, x0 + 1)
    v10, v11 = get(y0 + 1, x0), get(y0 + 1, x0 + 1)
    return (v00 * (1 - fx) + v01 * fx) * (1 - fy) + (v10 * (1 - fx) + v11 * fx) * fy


def encode(h, q):
    """Heights in steps of q, each row as differences from the left, zigzagged (0, -1, 1, -2, ... as 0, 1, 2, 3, ...)
    to 16 bits, all the high bytes then all the low bytes (which gzip packs about a fifth smaller), gzipped."""
    v = np.round(np.maximum(h, 0) / q).astype(np.int32)
    d = np.diff(v, axis=1, prepend=0)
    z = np.where(d >= 0, 2 * d, -2 * d - 1).astype(np.uint16)
    return gzip.compress((z >> 8).astype(np.uint8).tobytes() + (z & 255).astype(np.uint8).tobytes(), 9, mtime=0)


def build(out, box=None):
    lon_a, lon_b, lat_a, lat_b = box or (-180, 180, -LAT, LAT)
    # 1. zoom 5 everywhere in the box, to find where there is land
    def tiles_for(z, la0, la1, lo0, lo1):
        n = 2 ** z
        ys = range(max(0, int(merc_y(min(la1, 85), z) // 256)), min(n - 1, int(merc_y(max(la0, -85), z) // 256)) + 1)
        xs = range(int((lo0 + 180) / 360 * n), min(n - 1, int((lo1 + 180) / 360 * n - 1e-9)) + 1)
        return [(x, y) for y in ys for x in xs]
    z5 = fetch_all(5, tiles_for(5, lat_a, lat_b, lon_a, lon_b))
    want6 = []
    for (x, y), t in z5.items():
        for i in range(2):
            for j in range(2):
                if (t[j * 128:(j + 1) * 128, i * 128:(i + 1) * 128] > 0).any():
                    want6.append((2 * x + i, 2 * y + j))
    log(f"zoom 5: {len(z5)} tiles; zoom 6: {len(want6)} with land")
    z6 = fetch_all(6, want6)
    # 2. level 2: the fine grid, tile by tile (with a one-cell border); level 1 from it
    lv1, lv2 = LEVELS[0], LEVELS[1]
    n2 = round(lv2[2] / FINE)
    f = round(lv1[1] / FINE)
    n1 = round(lv1[2] / lv1[1])
    big = {}                                                  # level 1 tile key -> its grid, filled from level 2
    index = {"v": 1, "lat": LAT, "levels": []}
    h = hashlib.sha1()
    t2 = []
    for d, lv in ((lv2[2], lv2), (lv1[2], lv1)):
        os.makedirs(os.path.join(out, str(lv[0])), exist_ok=True)
    for la in range(-LAT, LAT, lv2[2]):
        if la + lv2[2] <= lat_a or la >= lat_b:
            continue
        for lo in range(-180, 180, lv2[2]):
            if lo + lv2[2] <= lon_a or lo >= lon_b:
                continue
            g = sample(z6, 6, lo - FINE, la - FINE, n2 + 2, FINE)
            g = np.where(g > 0, g, 0)
            # where only zoom 5 was read (no land there), it says sea; fill those from zoom 5 anyway
            inner = g[1:-1, 1:-1]
            k1 = (math.floor((lo + 180) / lv1[2]) * lv1[2] - 180, math.floor((la + 90) / lv1[2]) * lv1[2] - 90)
            B = big.setdefault(k1, np.zeros((n1 * f, n1 * f), np.float32))
            r = (k1[1] + lv1[2] - (la + lv2[2])) * n2 // lv2[2]
            c = (lo - k1[0]) * n2 // lv2[2]
            B[r:r + n2, c:c + n2] = inner
            if not (inner > 0).any():
                continue
            b = encode(g, lv2[3]); h.update(b)
            key = f"{lo}_{la}"
            with open(os.path.join(out, "2", key + ".bin"), "wb") as fo:
                fo.write(b)
            t2.append(key)
    # level 1: mean of f x f fine cells; borders from the neighbouring tiles
    coarse = {k: v.reshape(n1, f, n1, f).mean(axis=(1, 3)) for k, v in big.items()}
    t1 = []
    for (lo, la), c in coarse.items():
        if not (c > 0).any():
            continue
        g = np.zeros((n1 + 2, n1 + 2), np.float32); g[1:-1, 1:-1] = c
        def nb(dlo, dla):
            k = (((lo + dlo + 180) % 360) - 180, la + dla)
            return coarse.get(k)
        e = nb(lv1[2], 0); g[1:-1, -1] = e[:, 0] if e is not None else c[:, -1]
        w = nb(-lv1[2], 0); g[1:-1, 0] = w[:, -1] if w is not None else c[:, 0]
        nn = nb(0, lv1[2]); g[0, 1:-1] = nn[-1, :] if nn is not None else c[0, :]
        s = nb(0, -lv1[2]); g[-1, 1:-1] = s[0, :] if s is not None else c[-1, :]
        g[0, 0], g[0, -1], g[-1, 0], g[-1, -1] = g[0, 1], g[0, -2], g[-1, 1], g[-1, -2]
        b = encode(g, lv1[3]); h.update(b)
        key = f"{lo}_{la}"
        with open(os.path.join(out, "1", key + ".bin"), "wb") as fo:
            fo.write(b)
        t1.append(key)
    for lv, t in ((lv1, t1), (lv2, t2)):
        index["levels"].append({"lv": lv[0], "d": lv[2], "n": round(lv[2] / lv[1]), "q": lv[3], "t": sorted(t)})
    index["id"] = h.hexdigest()[:10]
    with open(os.path.join(out, "index.json"), "w") as fo:
        json.dump(index, fo, separators=(",", ":"))
    size = lambda lv: sum(os.path.getsize(os.path.join(out, str(lv), k + ".bin")) for k in (t1 if lv == 1 else t2))
    return f"terrain: level 1 {size(1) / 1e6:.2f} MB in {len(t1)} tiles, level 2 {size(2) / 1e6:.1f} MB in {len(t2)} tiles"


def main():
    out, cache = sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else None
    box = tuple(float(v) for v in os.environ["TERRAIN_BOX"].split(",")) if os.environ.get("TERRAIN_BOX") else None
    if cache and not box and os.path.exists(os.path.join(cache, "index.json")):
        shutil.copytree(cache, out, dirs_exist_ok=True)
        note = "from the cache"
    else:
        if os.path.exists(out):
            shutil.rmtree(out)
        os.makedirs(out)
        note = build(out, box)
        if cache and not box:
            shutil.copytree(out, cache, dirs_exist_ok=True)
    print(f"::notice title=Terrain::{note}")


if __name__ == "__main__":
    main()
