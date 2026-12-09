#!/usr/bin/env python3
"""Estimate turbulence along a flight route from NOAA's GFS forecast.

NOAA's own turbulence forecast (GTG, in the WAFS 0.25-degree hazard files) left
the public NOMADS server in 2024 and now needs a WIFS account, which is only for
aviation operators. So by default this script rebuilds a GTG-style forecast from
the open GFS files instead:

  1. finds the newest GFS run that covers the flight (AWS, then NOMADS),
  2. downloads only the wind, temperature, terrain and convective-cloud records
     (via .idx byte ranges),
  3. works out three clear-air turbulence indices on each pressure level, averages
     them and scales the result to eddy dissipation rate (EDR), adds a mountain-wave
     term, and takes the larger. The scaling is fitted to NOAA's real GTG over the
     US, the one region where it is still public (tools/fit_to_gtg.py),
  4. samples that along a great-circle track for every flight level, and
  5. writes a small JSON file for the WTD phone page (index.html).

--source wafs keeps the original GTG path for anyone who can still reach the files.

Examples
  python gtg_route.py --from SYD --to HKG --window-hours 96 --out latest.json
      # the whole route for 4 days; pick the flight on the page
  python gtg_route.py --from SYD --to HKG --dep 2026-12-12T22:20+11:00 \\
      --duration 9h --flight CX138 --out latest.json       # one flight only
  python gtg_route.py --list      # WAFS only: show what the newest WAFS file contains

Needs Python 3.10+, numpy and eccodes:  pip install numpy eccodes
"""
from __future__ import annotations

import argparse
import http.client
import json
import math
import os
import re
import sys
import tempfile
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

AIRPORTS = {
    "SYD": (-33.9461, 151.1772, "Sydney", "Australia/Sydney"),
    "HKG": (22.3080, 113.9185, "Hong Kong", "Asia/Hong_Kong"),
    "KMQ": (36.3946, 136.4067, "Komatsu", "Asia/Tokyo"),
    "LHR": (51.4700, -0.4543, "London Heathrow", "Europe/London"),
    "NRT": (35.7720, 140.3929, "Tokyo Narita", "Asia/Tokyo"),
    "HND": (35.5494, 139.7798, "Tokyo Haneda", "Asia/Tokyo"),
    "MEL": (-37.6690, 144.8410, "Melbourne", "Australia/Melbourne"),
    "BNE": (-27.3842, 153.1175, "Brisbane", "Australia/Brisbane"),
    "SIN": (1.3644, 103.9915, "Singapore", "Asia/Singapore"),
}

# Where NOMADS has kept the WAFS 0.25-degree files. Tried in order.
NOMADS_DIRS = [
    "https://nomads.ncep.noaa.gov/pub/data/nccf/com/gfs/prod/gfs.{ymd}/{hh}/atmos/",
    "https://nomads.ncep.noaa.gov/pub/data/nccf/com/wafs/prod/wafs.{ymd}/{hh}/grib2/0p25/",
    "https://nomads.ncep.noaa.gov/pub/data/nccf/com/wafs/prod/wafs.{ymd}/{hh}/",
]
# NOAA's open GFS files, used for the wind-based estimate. Tried in order.
GFS_MIRRORS = [
    "https://noaa-gfs-bdp-pds.s3.amazonaws.com/gfs.{ymd}/{hh}/atmos/",
    "https://nomads.ncep.noaa.gov/pub/data/nccf/com/gfs/prod/gfs.{ymd}/{hh}/atmos/",
]
GFS_FILES = ("gfs.t{hh}z.pgrb2.0p25.f{fhr:03d}", "gfs.t{hh}z.pgrb2b.0p25.f{fhr:03d}")
GFS_STEP_H = 3          # forecast hours used; GFS is 3-hourly beyond f120
GFS_MAX_FHR = 384
WIND_HPA = list(range(125, 501, 25))   # levels fetched; estimates are made for 150-475 hPa
LOW_HPA = 700           # wind level for the mountain-wave term
CB_TOP_HPA = 400.0      # convective cloud counts as a storm when its top is above this level

# The estimate follows the published GTG recipe (Sharman & Pearson 2017): several
# turbulence indices, each put on a common scale, averaged, then scaled to EDR, with a
# separate mountain-wave term and the larger of the two taken.
#
# INDEX_STATS: median and upper spread of ln(index) in near-global GFS 0.25-degree
# fields, from `python gtg_route.py --calibrate`.
# CAT_FIT, MWT_FIT: ln(EDR) = a + b * x, fitted so the estimate has the same
# distribution as NOAA's real GTG over the US, from tools/fit_to_gtg.py. x is the
# averaged index score for CAT and ln(terrain roughness * 700 hPa wind) for MWT.
INDEX_STATS = {
    "ellrod1": (-15.701, 1.146),
    "brown2": (-20.962, 1.633),
    "frontRi": (-25.032, 2.266),
}
CAT_FIT = (-2.673, 0.4345)
MWT_FIT = (-8.762, 0.7910)
MWT_MIN = 1465          # terrain roughness (m) * wind (m/s) below which there is no mountain-wave term
EDR_MAX = 1.0

FILE_RE = re.compile(r'href="(?:[^"]*/)?([^"/]*?wafs[^"/]*?0p25[^"/]*?\.grib2)"', re.I)
FHR_RE = re.compile(r"f(\d{2,3})\D*\.grib2$", re.I)
LEVEL_RE = re.compile(r"^\s*(\d+(?:\.\d+)?)\s*mb\s*$", re.I)
UA = "wtd-gtg-route/1.0 (+https://github.com/ryanlleung/wtd)"

# EDR categories (m^(2/3) s^-1). ICAO-style: moderate from 0.20, severe from 0.45.
DEFAULT_THRESHOLDS = {"light": 0.10, "moderate": 0.20, "severe": 0.45}


def log(*a):
    print(*a, file=sys.stderr, flush=True)


# --------------------------------------------------------------------------- HTTP

def http_get(url, rng=None, timeout=90, tries=4):
    """GET a URL (optionally a byte range). Retries transient failures."""
    err = None
    for k in range(tries):
        headers = {"User-Agent": UA}
        if rng:
            headers["Range"] = f"bytes={rng[0]}-" + ("" if rng[1] is None else str(rng[1]))
        req = urllib.request.Request(url, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                body = r.read()
                if rng and getattr(r, "status", 206) == 200:  # server ignored Range
                    body = body[rng[0]: None if rng[1] is None else rng[1] + 1]
                return body
        except urllib.error.HTTPError as e:
            if e.code in (403, 404):
                raise
            err = e
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError, http.client.HTTPException) as e:
            err = e
        time.sleep(2 * (k + 1))
    raise RuntimeError(f"GET {url} failed: {err}")


# ------------------------------------------------------------------ file discovery

def parse_listing(html):
    """Map forecast hour -> best WAFS 0.25-degree file name in a directory listing."""
    best = {}
    for m in FILE_RE.finditer(html):
        name = m.group(1)
        fm = FHR_RE.search(name)
        if not fm:
            continue
        fhr = int(fm.group(1))
        low = name.lower()
        score = 0 if "unblended" in low else (2 if "blended" in low else 1)
        if fhr not in best or score > best[fhr][0]:
            best[fhr] = (score, name)
    return {f: n for f, (s, n) in best.items()}


def list_cycle(cycle, base_override=None):
    ymd, hh = cycle.strftime("%Y%m%d"), cycle.strftime("%H")
    for d in ([base_override] if base_override else NOMADS_DIRS):
        url = d.format(ymd=ymd, hh=hh)
        if not url.endswith("/"):
            url += "/"
        try:
            html = http_get(url, timeout=30, tries=2).decode("utf-8", "replace")
        except Exception:
            continue
        files = parse_listing(html)
        if files:
            return url, files
    return None, {}


def select_hours(hours, need0, need1):
    """Forecast hours needed to bracket the interval [need0, need1] (hours after cycle)."""
    hours = sorted(hours)
    below = [h for h in hours if h <= need0]
    above = [h for h in hours if h >= need1]
    start = below[-1] if below else hours[0]
    end = above[0] if above else hours[-1]
    return [h for h in hours if start <= h <= end]


def coverage(hours, need0, need1):
    if not hours or need1 <= need0:
        return 0.0
    lo, hi = max(need0, min(hours)), min(need1, max(hours))
    return max(0.0, min(1.0, (hi - lo) / (need1 - need0)))


def choose_cycle(dep, arr, base_override=None, now=None, back_hours=72):
    now = now or datetime.now(timezone.utc)
    c = now.replace(minute=0, second=0, microsecond=0)
    c -= timedelta(hours=c.hour % 6)
    best = None
    for k in range(back_hours // 6 + 1):
        cyc = c - timedelta(hours=6 * k)
        url, files = list_cycle(cyc, base_override)
        if not files:
            log(f"  {cyc:%Y-%m-%d %HZ}: no WAFS files found")
            continue
        n0 = (dep - cyc).total_seconds() / 3600
        n1 = (arr - cyc).total_seconds() / 3600
        hrs = sorted(files)
        cov = coverage(hrs, n0, n1)
        log(f"  {cyc:%Y-%m-%d %HZ}: f{hrs[0]:03d}-f{hrs[-1]:03d} available, covers {cov:.0%} of the flight")
        pick = (cyc, url, {h: files[h] for h in select_hours(hrs, n0, n1)}, cov)
        if cov >= 0.999:
            return pick
        if best is None or cov > best[3]:
            best = pick
    if best and best[3] > 0:
        log(f"WARNING: no run covers the whole flight; using {best[0]:%Y-%m-%d %HZ} ({best[3]:.0%}).")
        return best
    raise SystemExit(
        "No WAFS run covers this flight yet. NOAA's turbulence forecast only reaches "
        "about 36-48 hours ahead, so try again closer to departure, or check the "
        "file locations with --list.")


# ------------------------------------------------------------------- .idx handling

@dataclass
class Rec:
    num: str
    start: int
    end: int | None
    var: str
    level: str
    desc: str


def parse_idx(text):
    rows = []
    for line in text.splitlines():
        p = line.strip().split(":")
        if len(p) < 6 or not p[1].isdigit():
            continue
        rows.append((p[0], int(p[1]), p[3], p[4], ":".join(p[5:])))
    offsets = sorted({r[1] for r in rows})
    nxt = {o: (offsets[i + 1] - 1 if i + 1 < len(offsets) else None) for i, o in enumerate(offsets)}
    return [Rec(n, off, nxt[off], var, lev, desc) for n, off, var, lev, desc in rows]


def pick_records(recs, edr_re, cb_re):
    edr = [r for r in recs if edr_re.search(r.var) and LEVEL_RE.match(r.level)]
    cb = [r for r in recs if cb_re.search(r.var)] if cb_re else []
    return edr, cb


def merged_ranges(recs):
    spans = sorted({(r.start, r.end) for r in recs}, key=lambda s: s[0])
    out = []
    for s, e in spans:
        if out and out[-1][1] is not None and s == out[-1][1] + 1:
            out[-1] = (out[-1][0], e)
        else:
            out.append((s, e))
    return out


# --------------------------------------------------------------------- geometry

def to_xyz(lat, lon):
    la, lo = math.radians(lat), math.radians(lon)
    return (math.cos(la) * math.cos(lo), math.cos(la) * math.sin(lo), math.sin(la))


def gc_interp(a, b, f):
    """Point at fraction f along the great circle from a=(lat,lon) to b."""
    p, q = to_xyz(*a), to_xyz(*b)
    dot = max(-1.0, min(1.0, sum(x * y for x, y in zip(p, q))))
    om = math.acos(dot)
    if om < 1e-9:
        return a
    s0, s1 = math.sin((1 - f) * om) / math.sin(om), math.sin(f * om) / math.sin(om)
    x, y, z = (s0 * u + s1 * v for u, v in zip(p, q))
    return (math.degrees(math.atan2(z, math.hypot(x, y))), math.degrees(math.atan2(y, x)))


def gc_km(a, b):
    p, q = to_xyz(*a), to_xyz(*b)
    dot = max(-1.0, min(1.0, sum(x * y for x, y in zip(p, q))))
    return 6371.0 * math.acos(dot)


def hpa_to_fl(p):
    """ISA pressure altitude in hundreds of feet."""
    if p >= 226.32:
        h = 44330.8 * (1 - (p / 1013.25) ** 0.190263)
    else:
        h = 11000 + 6341.62 * math.log(226.32 / p)
    return h * 3.28084 / 100


def planned_fl(t, dur, cruise, climb=25.0, descent=30.0):
    if t <= 0 or t >= dur:
        return 0.0
    return cruise * min(1.0, t / climb, (dur - t) / descent)


def build_track(a, b, dur_min, step_min, cruise, climb, descent):
    n = max(2, int(math.ceil(dur_min / step_min)) + 1)
    pts = []
    for i in range(n):
        t = min(dur_min, i * step_min)
        lat, lon = gc_interp(a, b, t / dur_min)
        pts.append({"t": t, "lat": lat, "lon": lon, "fl": planned_fl(t, dur_min, cruise, climb, descent)})
    if pts[-1]["t"] < dur_min:
        lat, lon = b
        pts.append({"t": dur_min, "lat": lat, "lon": lon, "fl": 0.0})
    return pts


def unwrap_lons(lons):
    out = [lons[0]]
    for lo in lons[1:]:
        d = (lo - out[-1] + 540) % 360 - 180
        out.append(out[-1] + d)
    return out


# ------------------------------------------------------------- gridded fields

@dataclass
class Crop:
    """A field cut to the route's box. lats/lons are axes; lons are unwrapped."""
    lats: object
    lons: object
    data: object


@dataclass
class Window:
    lat_min: float
    lat_max: float
    lon_min: float  # unwrapped, continuous with the track
    lon_max: float


def route_window(track, margin_deg=2.5):
    lats = [p["lat"] for p in track]
    lons = unwrap_lons([p["lon"] for p in track])
    return Window(min(lats) - margin_deg, max(lats) + margin_deg,
                  min(lons) - margin_deg, max(lons) + margin_deg)


def crop_grid(grid, la1, la2, lo1, dlon, win):
    import numpy as np
    nj, ni = grid.shape
    lats = np.linspace(la1, la2, nj)
    jj = np.where((lats >= win.lat_min) & (lats <= win.lat_max))[0]
    k0 = math.floor((win.lon_min - lo1) / dlon)
    k1 = math.ceil((win.lon_max - lo1) / dlon)
    ks = np.arange(k0, k1 + 1)
    global_lon = abs(ni * dlon - 360) < 1e-6
    if global_lon:
        ii = ks % ni
    else:
        ks = ks[(ks >= 0) & (ks < ni)]
        ii = ks
    data = grid[np.ix_(jj, ii)].astype("float32")
    return Crop(lats[jj], lo1 + ks * dlon, data)


def corridor_max(crop, lat, lon, r_km):
    """Highest value within r_km of (lat, lon); nearest cell if r_km is 0."""
    import numpy as np
    lons = crop.lons
    mid = 0.5 * (float(lons[0]) + float(lons[-1]))
    lon = lon + 360 * round((mid - lon) / 360)
    dlat = r_km / 111.2
    dlon = r_km / (111.2 * max(math.cos(math.radians(lat)), 0.05))
    jj = np.where(np.abs(crop.lats - lat) <= dlat)[0]
    ii = np.where(np.abs(lons - lon) <= dlon)[0]
    if r_km <= 0 or jj.size == 0 or ii.size == 0:
        jj = np.array([int(np.argmin(np.abs(crop.lats - lat)))])
        ii = np.array([int(np.argmin(np.abs(lons - lon)))])
    sub = crop.data[np.ix_(jj, ii)]
    if sub.size == 0 or np.all(np.isnan(sub)):
        return float("nan")
    return float(np.nanmax(sub))


def blend(v0, v1, w):
    if math.isnan(v0):
        return v1
    if math.isnan(v1):
        return v0
    return (1 - w) * v0 + w * v1


def sample_track(track, dep, edr_fields, cb_fields, r_km):
    """edr_fields: {valid_time: {hpa: Crop}}; cb_fields: {valid_time: Crop}."""
    times = sorted(edr_fields)
    levels = sorted({lev for t in times for lev in edr_fields[t]}, reverse=True)  # high pressure first
    cb_times = sorted(cb_fields)

    def bracket(ts, when):
        if not ts:
            return None
        if when <= ts[0]:
            return ts[0], ts[0], 0.0
        if when >= ts[-1]:
            return ts[-1], ts[-1], 0.0
        for a, b in zip(ts, ts[1:]):
            if a <= when <= b:
                return a, b, (when - a).total_seconds() / max(1.0, (b - a).total_seconds())
        return None

    out = []
    for p in track:
        when = dep + timedelta(minutes=p["t"])
        edr = []
        br = bracket(times, when)
        for lev in levels:
            if br is None:
                edr.append(None)
                continue
            a, b, w = br
            fa, fb = edr_fields[a].get(lev), edr_fields[b].get(lev)
            v0 = corridor_max(fa, p["lat"], p["lon"], r_km) if fa is not None else float("nan")
            v1 = corridor_max(fb, p["lat"], p["lon"], r_km) if fb is not None else float("nan")
            v = blend(v0, v1, w)
            edr.append(None if math.isnan(v) else round(max(0.0, v), 3))
        cb = None
        brc = bracket(cb_times, when)
        if brc:
            a, b, w = brc
            v = blend(corridor_max(cb_fields[a], p["lat"], p["lon"], r_km),
                      corridor_max(cb_fields[b], p["lat"], p["lon"], r_km), w)
            cb = None if math.isnan(v) else round(max(0.0, v), 2)
        out.append({"t": round(p["t"], 1), "lat": round(p["lat"], 3), "lon": round(p["lon"], 3),
                    "fl": round(p["fl"]), "edr": edr, "cb": cb})
    return levels, out


# --------------------------------------------------------------- GRIB decoding

def decode_fields(path, recs, win):
    """Decode a file holding exactly `recs` (in order). Returns list of (Rec, Crop)."""
    import eccodes
    import numpy as np
    eccodes.codes_grib_multi_support_on()
    got = []
    with open(path, "rb") as f:
        while True:
            gid = eccodes.codes_grib_new_from_file(f)
            if gid is None:
                break
            try:
                g = lambda k: eccodes.codes_get(gid, k)
                ni, nj = int(g("Ni")), int(g("Nj"))
                la1 = float(g("latitudeOfFirstGridPointInDegrees"))
                la2 = float(g("latitudeOfLastGridPointInDegrees"))
                lo1 = float(g("longitudeOfFirstGridPointInDegrees"))
                lo2 = float(g("longitudeOfLastGridPointInDegrees"))
                vals = np.asarray(eccodes.codes_get_values(gid), dtype="float64")
                if int(g("bitmapPresent")):
                    vals[vals == float(g("missingValue"))] = np.nan
                grid = vals.reshape(ni, nj).T if int(g("jPointsAreConsecutive")) else vals.reshape(nj, ni)
                dlon = ((lo2 - lo1) % 360) / (ni - 1) if ni > 1 else 0.25
                got.append((str(g("typeOfLevel")), crop_grid(grid, la1, la2, lo1, dlon, win)))
            finally:
                eccodes.codes_release(gid)
    if len(got) != len(recs):
        log(f"WARNING: expected {len(recs)} fields, decoded {len(got)}; matching by level type.")
        edr_recs = [r for r in recs if LEVEL_RE.match(r.level)]
        cb_recs = [r for r in recs if not LEVEL_RE.match(r.level)]
        pairs = []
        for tol, crop in got:
            pool = edr_recs if tol.startswith("isobaric") else cb_recs
            if pool:
                pairs.append((pool.pop(0), crop))
        return pairs
    return [(r, c) for r, (_, c) in zip(recs, got)]


def fetch_hour(url, edr_re, cb_re, win, workdir):
    idx_text = http_get(url + ".idx", timeout=60).decode("utf-8", "replace")
    recs = parse_idx(idx_text)
    edr, cb = pick_records(recs, edr_re, cb_re)
    if not edr:
        names = sorted({f"{r.var} @ {r.level}" for r in recs})
        raise SystemExit("No turbulence records matched --edr-var in " + url +
                         "\nRecords in this file:\n  " + "\n  ".join(names[:80]))
    wanted = sorted({r.num: r for r in edr + cb}.values(), key=lambda r: r.start)
    path = os.path.join(workdir, os.path.basename(url) + ".sub")
    with open(path, "wb") as f:
        for s, e in merged_ranges(wanted):
            f.write(http_get(url, rng=(s, e), timeout=180))
    # A merged range holds every record that shares its offsets, in file order.
    return decode_fields(path, wanted, win), edr, cb


# ------------------------------------------- estimate from GFS winds (Ellrod index)

def gradients(a, lats, lons):
    """d/dx and d/dy (per metre) of a field on a lat/lon grid."""
    import numpy as np
    R = 6.371e6
    phi, lam = np.radians(np.asarray(lats, float)), np.radians(np.asarray(lons, float))
    cos = np.maximum(np.cos(phi), 0.05)[:, None]
    return np.gradient(a, lam, axis=1) / (R * cos), np.gradient(a, phi, axis=0) / R


def deformation(u, v, lats, lons):
    """Total horizontal deformation (1/s) of a wind field on a lat/lon grid."""
    import numpy as np
    ux, uy = gradients(u, lats, lons)
    vx, vy = gradients(v, lats, lons)
    return np.hypot(ux - vy, vx + uy)


def hpa_to_m(p):
    return hpa_to_fl(p) * 30.48


def cat_indices(u, v, t, hpa, lats, lons):
    """Clear-air turbulence indices at level hpa. u, v, t: {hpa: 2-D array}.
    Vertical differences use the levels above and below; None if either is missing.
      ellrod1  vertical wind shear * deformation
      brown2   sqrt(0.3 * absolute vorticity^2 + deformation^2) * shear^2
      frontRi  frontogenesis / Richardson number"""
    import numpy as np
    levs = sorted(set(u) & set(v) & set(t))
    if hpa not in levs:
        return None
    k = levs.index(hpa)
    if k == 0 or k == len(levs) - 1:
        return None
    pa, pb = levs[k - 1], levs[k + 1]          # above and below
    dz = hpa_to_m(pa) - hpa_to_m(pb)
    theta = lambda q: t[q] * (1000.0 / q) ** 0.2857
    shear = np.hypot(u[pa] - u[pb], v[pa] - v[pb]) / dz
    n2 = 9.80665 / theta(hpa) * (theta(pa) - theta(pb)) / dz
    ri = np.maximum(n2, 1e-6) / np.maximum(shear ** 2, 1e-9)
    ux, uy = gradients(u[hpa], lats, lons)
    vx, vy = gradients(v[hpa], lats, lons)
    tx, ty = gradients(theta(hpa), lats, lons)
    de = np.hypot(ux - vy, vx + uy)
    absvort = vx - uy + 2 * 7.292e-5 * np.sin(np.radians(np.asarray(lats, float)))[:, None]
    front = np.abs(tx * tx * ux + ty * ty * vy + tx * ty * (vx + uy)) / np.maximum(np.hypot(tx, ty), 1e-9)
    return {"ellrod1": shear * de, "brown2": np.sqrt(0.3 * absvort ** 2 + de ** 2) * shear ** 2, "frontRi": front / ri}


def index_score(ind):
    """Average of the indices, each as (ln(index) - median) / spread."""
    import numpy as np
    zs = [np.clip((np.log(np.maximum(ind[n], 1e-30)) - m) / sd, -4, 6) for n, (m, sd) in INDEX_STATS.items()]
    return np.mean(zs, axis=0)


def cat_edr(ind):
    import numpy as np
    return np.minimum(EDR_MAX, np.exp(CAT_FIT[0] + CAT_FIT[1] * index_score(ind)))


def terrain_roughness(h):
    """Standard deviation of terrain height (m) in the 5x5 cells around each point."""
    import numpy as np
    from numpy.lib.stride_tricks import sliding_window_view
    return sliding_window_view(np.pad(np.asarray(h, float), 2, mode="edge"), (5, 5)).std(axis=(2, 3))


def mwt_edr(rough, speed):
    """Mountain-wave turbulence: rough terrain under strong low-level wind. 0 elsewhere."""
    import numpy as np
    x = rough * speed
    return np.where(x >= MWT_MIN, np.minimum(EDR_MAX, np.exp(MWT_FIT[0] + MWT_FIT[1] * np.log(np.maximum(x, 1e-9)))), 0.0)


def gfs_hours(n0, n1, step=GFS_STEP_H):
    """Forecast hours (multiples of step) that bracket [n0, n1] hours after the run."""
    h0 = max(0, int(math.floor(n0 / step)) * step)
    h1 = max(h0, int(math.ceil(n1 / step)) * step)
    return list(range(h0, h1 + 1, step))


def pick_gfs_records(recs):
    """Wind and temperature on WIND_HPA levels, the low-level wind and terrain height
    for mountain waves, and the convective-cloud records."""
    out = []
    for r in recs:
        m = LEVEL_RE.match(r.level)
        if r.var in ("UGRD", "VGRD", "TMP") and m and float(m.group(1)) in WIND_HPA:
            out.append(r)
        elif r.var in ("UGRD", "VGRD") and m and float(m.group(1)) == LOW_HPA:
            out.append(r)
        elif (r.var, r.level) == ("HGT", "surface"):
            out.append(r)
        elif (r.var, r.level) in (("PRES", "convective cloud top level"), ("TCDC", "convective cloud layer")) \
                and "ave" not in r.desc:
            out.append(r)
    return sorted({r.num: r for r in out}.values(), key=lambda r: r.start)


def choose_gfs_cycle(dep, arr, now=None, back=8):
    """Newest GFS run whose files for the whole flight are published. Returns (cycle, base, hours)."""
    now = now or datetime.now(timezone.utc)
    c = now.replace(minute=0, second=0, microsecond=0)
    c -= timedelta(hours=c.hour % 6)
    for k in range(back):
        cyc = c - timedelta(hours=6 * k)
        hours = gfs_hours((dep - cyc).total_seconds() / 3600, (arr - cyc).total_seconds() / 3600)
        if hours[-1] > GFS_MAX_FHR:
            raise SystemExit(f"The flight is more than {GFS_MAX_FHR // 24} days away, beyond the GFS forecast.")
        ymd, hh = cyc.strftime("%Y%m%d"), cyc.strftime("%H")
        for mirror in GFS_MIRRORS:
            base = mirror.format(ymd=ymd, hh=hh)
            try:  # the last hour is published last, so it shows the run is complete enough
                for tmpl in GFS_FILES:
                    http_get(base + tmpl.format(hh=hh, fhr=hours[-1]) + ".idx", timeout=30, tries=2)
            except Exception:
                continue
            log(f"  {cyc:%Y-%m-%d %HZ}: f{hours[0]:03d}-f{hours[-1]:03d} available")
            return cyc, base, hours
        log(f"  {cyc:%Y-%m-%d %HZ}: not published yet")
    raise SystemExit("Couldn't find a GFS run on AWS or NOMADS. Try again later.")


def fetch_gfs_file(url, win, workdir):
    """Download and decode the wind and convective-cloud records of one GFS file."""
    from concurrent.futures import ThreadPoolExecutor
    recs = pick_gfs_records(parse_idx(http_get(url + ".idx", timeout=60).decode("utf-8", "replace")))
    if not recs:
        return []
    with ThreadPoolExecutor(6) as ex:
        parts = list(ex.map(lambda se: http_get(url, rng=se, timeout=180), merged_ranges(recs)))
    path = os.path.join(workdir, os.path.basename(url) + ".sub")
    with open(path, "wb") as f:
        for part in parts:
            f.write(part)
    pairs = decode_fields(path, recs, win)
    os.remove(path)
    if len(pairs) != len(recs):
        raise SystemExit(f"Decoded {len(pairs)} of {len(recs)} records from {url}")
    return pairs


def sort_gfs(pairs):
    """Decoded records -> ({var: {hpa: array}}, {name: Crop} for the single-level fields, a Crop for the grid)."""
    lev, single, ref = {"UGRD": {}, "VGRD": {}, "TMP": {}}, {}, None
    for rec, crop in pairs:
        m = LEVEL_RE.match(rec.level)
        if m and rec.var in lev:
            lev[rec.var][float(m.group(1))] = crop.data.astype("float64")
            ref = crop
        elif not m:
            single[rec.var] = crop
    return lev, single, ref


def gfs_hour_fields(pairs):
    """Turn one forecast hour's decoded records into ({hpa: EDR Crop}, storm Crop or None)."""
    import numpy as np
    lev, single, ref = sort_gfs(pairs)
    u, v, t = lev["UGRD"], lev["VGRD"], lev["TMP"]
    mwt = 0.0
    if "HGT" in single and LOW_HPA in u and LOW_HPA in v and single["HGT"].data.shape == u[LOW_HPA].shape:
        mwt = mwt_edr(terrain_roughness(single["HGT"].data), np.hypot(u[LOW_HPA], v[LOW_HPA]))
    edr = {}
    for p in sorted(u):
        ind = cat_indices(u, v, t, p, ref.lats, ref.lons) if p != LOW_HPA else None
        if ind is not None:
            edr[p] = Crop(ref.lats, ref.lons, np.maximum(cat_edr(ind), mwt).astype("float32"))
    top, cover, cb = single.get("PRES"), single.get("TCDC"), None
    if top is not None and cover is not None and top.data.shape == cover.data.shape:
        deep = top.data < CB_TOP_HPA * 100  # Pa; missing where there is no convective cloud
        cb = Crop(top.lats, top.lons, np.where(deep, np.nan_to_num(cover.data) / 100.0, 0.0).astype("float32"))
    return edr, cb


def gfs_hours_fields(cycle, base, hours, win):
    """Yield (valid time, {hpa: EDR Crop}, storm Crop or None, file names) for each forecast hour."""
    hh = cycle.strftime("%H")
    with tempfile.TemporaryDirectory() as tmp:
        for fhr in hours:
            valid = cycle + timedelta(hours=fhr)
            pairs, names = [], []
            for tmpl in GFS_FILES:
                name = tmpl.format(hh=hh, fhr=fhr)
                log(f"  f{fhr:03d} ({valid:%d %b %H:%MZ}) {name}")
                pairs += fetch_gfs_file(base + name, win, tmp)
                names.append(name)
            edr, cb = gfs_hour_fields(pairs)
            if not edr:
                raise SystemExit(f"No wind records found for f{fhr:03d} at {base}")
            yield valid, edr, cb, names


def gfs_source(cycle, files, has_cb):
    return {
        "cycle": cycle, "coverage": 1.0, "files": files,
        "edr_vars": ["CAT: " + ", ".join(INDEX_STATS) + " from UGRD, VGRD, TMP",
                     "MWT: terrain roughness * %d mb wind" % LOW_HPA],
        "cb_vars": ["TCDC @ convective cloud layer, top above %d mb" % CB_TOP_HPA] if has_cb else [],
        "kind": "gfs-ellrod",
        "provider": "GTG-style estimate from the NOAA GFS 0.25-degree forecast, scaled to NOAA's GTG",
        "note": "Turbulence: a GTG-style estimate (eddy dissipation rate) from the NOAA GFS forecast, "
                "cut along a great-circle track. It combines three clear-air turbulence indices and a "
                "mountain-wave term, scaled to match NOAA's GTG where GTG is public (the US). It is "
                "not the official GTG forecast, which is no longer public for the rest of the world. "
                "Storm strip: deep convective cloud in the GFS forecast.",
    }


def collect_gfs(dep, arr, win):
    log("Looking for NOAA GFS runs:")
    cycle, base, hours = choose_gfs_cycle(dep, arr)
    log(f"Using run {cycle:%Y-%m-%d %HZ}, forecast hours {', '.join(str(h) for h in hours)}")
    edr_fields, cb_fields, used = {}, {}, []
    for valid, edr, cb, names in gfs_hours_fields(cycle, base, hours, win):
        edr_fields[valid] = edr
        if cb is not None:
            cb_fields[valid] = cb
        used += names
    src = gfs_source(cycle, used, bool(cb_fields))
    src.update(edr_fields=edr_fields, cb_fields=cb_fields)
    return src


def build_route(a, b, step_km=60.0):
    """Evenly spaced points along the great circle from a to b."""
    n = max(2, int(round(gc_km(a, b) / step_km)) + 1)
    pts = []
    for i in range(n):
        lat, lon = gc_interp(a, b, i / (n - 1))
        pts.append({"lat": lat, "lon": lon})
    return pts


def sample_route(route, edr, cb, levels, r_km):
    """One valid time: ([point][level] EDR, [point] storm cover), None where there is no data."""
    num = lambda v, nd: None if math.isnan(v) else round(max(0.0, v), nd)
    rows = [[num(corridor_max(edr[lev], p["lat"], p["lon"], r_km), 2) if lev in edr else None for lev in levels]
            for p in route]
    cbs = [num(corridor_max(cb, p["lat"], p["lon"], r_km), 2) if cb is not None else None for p in route]
    return rows, cbs


def route_file(args, a, b, thr):
    """Version 2 output: the whole route for every forecast time in a window, so the
    page can show any flight between the two airports, in either direction."""
    now = datetime.now(timezone.utc)
    end = now + timedelta(hours=args.window_hours)
    default = None
    if args.dep:
        dep, dur = parse_time(args.dep), parse_duration(args.duration)
        end = max(end, dep + timedelta(minutes=dur))
        default = {"flight": args.flight, "from": a["code"], "dep_utc": dep.strftime("%Y-%m-%dT%H:%M:%SZ"),
                   "duration_min": round(dur, 1), "cruise_fl": args.cruise_fl}
    route = build_route((a["lat"], a["lon"]), (b["lat"], b["lon"]))
    win = route_window(route)
    log(f"{a['code']}<->{b['code']}  any flight from {now:%Y-%m-%d %H:%MZ} to {end:%Y-%m-%d %H:%MZ}  "
        f"({gc_km((a['lat'], a['lon']), (b['lat'], b['lon'])):.0f} km, {len(route)} points)")
    log("Looking for NOAA GFS runs:")
    cycle, base, hours = choose_gfs_cycle(now, end)
    log(f"Using run {cycle:%Y-%m-%d %HZ}, forecast hours {hours[0]} to {hours[-1]}")
    times, edr_t, cb_t, used, levels, has_cb = [], [], [], [], None, False
    for valid, edr, cb, names in gfs_hours_fields(cycle, base, hours, win):
        levels = levels or sorted(edr, reverse=True)
        rows, cbs = sample_route(route, edr, cb, levels, args.corridor_km)
        times.append(valid.strftime("%Y-%m-%dT%H:%M:%SZ"))
        edr_t.append(rows)
        cb_t.append(cbs)
        used += names
        has_cb = has_cb or cb is not None
    src = gfs_source(cycle, [used[0], "...", used[-1]], has_cb)
    out = {
        "version": 2,
        "from": a, "to": b,
        "default_flight": default,
        "climb_min": args.climb_min, "descent_min": args.descent_min,
        "corridor_km": args.corridor_km,
        "thresholds": thr,
        "levels_fl": [round(hpa_to_fl(p)) for p in levels],
        "levels_hpa": levels,
        "times_utc": times,
        "route": [{"lat": round(p["lat"], 3), "lon": round(p["lon"], 3)} for p in route],
        "edr": edr_t,   # [time][route point][level]
        "cb": cb_t,     # [time][route point]
        "source": {k: src[k] for k in ("kind", "provider", "note", "coverage", "files", "edr_vars", "cb_vars")}
                  | {"run_utc": cycle.strftime("%Y-%m-%dT%HZ")},
        "generated_utc": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w") as f:
        json.dump(out, f, separators=(",", ":"))
    worst = max((v for t in edr_t for row in t for v in row if v is not None), default=None)
    log(f"Wrote {args.out} ({os.path.getsize(args.out) / 1024:.0f} KB): {len(times)} forecast times, "
        f"{len(route)} points, {len(levels)} levels" + (f", highest EDR {worst:.2f}" if worst is not None else ""))


def calibrate(hours=(24, 48, 72, 96)):
    """Print INDEX_STATS: the median and upper spread of ln(index) in near-global fields."""
    import numpy as np
    now = datetime.now(timezone.utc)
    cycle, base, _ = choose_gfs_cycle(now + timedelta(hours=max(hours) - 12), now + timedelta(hours=max(hours) - 12))
    win, hh, vals, wts = Window(-70, 70, 0, 359.75), cycle.strftime("%H"), {}, []
    with tempfile.TemporaryDirectory() as tmp:
        for fhr in hours:
            pairs = []
            for tmpl in GFS_FILES:
                pairs += fetch_gfs_file(base + tmpl.format(hh=hh, fhr=fhr), win, tmp)
            lev, _, ref = sort_gfs(pairs)
            w = np.repeat(np.cos(np.radians(ref.lats))[:, None], len(ref.lons), axis=1)
            for p in sorted(lev["UGRD"]):
                ind = cat_indices(lev["UGRD"], lev["VGRD"], lev["TMP"], p, ref.lats, ref.lons) if p != LOW_HPA else None
                if ind is not None:
                    for n, a in ind.items():
                        vals.setdefault(n, []).append(np.log(np.maximum(a, 1e-30))[::2, ::2].ravel())
                    wts.append(w[::2, ::2].ravel())
    w = np.concatenate(wts)
    print(f"# run {cycle:%Y-%m-%d %HZ}, forecast hours {hours}, 70S-70N, 150-475 hPa")
    print("INDEX_STATS = {")
    for n, parts in vals.items():
        x = np.concatenate(parts)
        order = np.argsort(x)
        xs, cw = x[order], np.cumsum(w[order]) / w.sum()
        q = lambda f: float(xs[np.searchsorted(cw, f)])
        # the spread of the upper half: 50th to 97.7th percentile is two standard deviations
        print(f'    "{n}": ({q(.5):.3f}, {(q(.977) - q(.5)) / 2:.3f}),')
    print("}")

# ------------------------------------------------------------------------ CLI

def parse_place(s):
    s = s.strip()
    if s.upper() in AIRPORTS:
        lat, lon, name, tz = AIRPORTS[s.upper()]
        return {"code": s.upper(), "name": name, "lat": lat, "lon": lon, "tz": tz}
    m = re.match(r"^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$", s)
    if m:
        return {"code": s, "name": s, "lat": float(m.group(1)), "lon": float(m.group(2))}
    raise SystemExit(f"Unknown place {s!r}: use one of {', '.join(sorted(AIRPORTS))} or 'lat,lon'.")


def parse_time(s):
    t = datetime.fromisoformat(s.strip().replace("Z", "+00:00"))
    if t.tzinfo is None:
        raise SystemExit("Give --dep with a time zone, e.g. 2026-12-12T22:20+11:00 or 2026-12-12T11:20Z.")
    return t.astimezone(timezone.utc)


def parse_duration(s):
    s = s.strip().lower().replace(" ", "")
    m = re.match(r"^(\d+(?:\.\d+)?)h(?:(\d+)m?)?$", s)
    if m:
        return float(m.group(1)) * 60 + float(m.group(2) or 0)
    m = re.match(r"^(\d+)m(?:in)?$", s)
    if m:
        return float(m.group(1))
    m = re.match(r"^(\d+):(\d{2})$", s)
    if m:
        return int(m.group(1)) * 60 + int(m.group(2))
    try:
        return float(s) * 60
    except ValueError:
        raise SystemExit(f"Can't read duration {s!r}: use 9h, 9h05, 545m or 9:05.")


def parse_thresholds(s):
    if not s:
        return dict(DEFAULT_THRESHOLDS)
    vals = [float(x) for x in s.split(",")]
    if len(vals) != 3 or not vals[0] < vals[1] < vals[2]:
        raise SystemExit("--thresholds needs three rising numbers: light,moderate,severe")
    return dict(zip(("light", "moderate", "severe"), vals))


def collect_wafs(dep, arr, win, args):
    edr_re = re.compile(args.edr_var, re.I)
    cb_re = re.compile(args.cb_var, re.I) if args.cb_var else None
    log("Looking for NOAA WAFS runs on NOMADS:")
    cycle, base, files, cov = choose_cycle(dep, arr, args.base_url)
    log(f"Using run {cycle:%Y-%m-%d %HZ}, forecast hours {', '.join(str(h) for h in files)}")

    edr_fields, cb_fields, edr_vars, cb_vars, used = {}, {}, set(), set(), []
    with tempfile.TemporaryDirectory() as tmp:
        for fhr, name in sorted(files.items()):
            url = base + name
            valid = cycle + timedelta(hours=fhr)
            log(f"  f{fhr:03d} ({valid:%d %b %H:%MZ}) {name}")
            pairs, er, cr = fetch_hour(url, edr_re, cb_re, win, tmp)
            used.append(name)
            for rec, crop in pairs:
                m = LEVEL_RE.match(rec.level)
                if m and edr_re.search(rec.var):
                    hpa = float(m.group(1))
                    edr_vars.add(rec.var)
                    slot = edr_fields.setdefault(valid, {})
                    if hpa in slot:  # e.g. mean and max EDR: keep the higher (conservative)
                        import numpy as np
                        slot[hpa] = Crop(crop.lats, crop.lons, np.fmax(slot[hpa].data, crop.data))
                    else:
                        slot[hpa] = crop
                elif cb_re and cb_re.search(rec.var):
                    cb_vars.add(f"{rec.var} @ {rec.level}")
                    prev = cb_fields.get(valid)
                    if prev is None:
                        cb_fields[valid] = crop
                    else:
                        import numpy as np
                        if prev.data.shape == crop.data.shape:
                            cb_fields[valid] = Crop(crop.lats, crop.lons, np.fmax(prev.data, crop.data))
    return {
        "cycle": cycle, "coverage": cov, "files": used, "edr_fields": edr_fields, "cb_fields": cb_fields,
        "edr_vars": sorted(edr_vars), "cb_vars": sorted(cb_vars), "kind": "wafs-gtg",
        "provider": "NOAA/NCEP WAFS 0.25-degree hazard grids (GTG turbulence, EDR) via NOMADS",
        "note": "Turbulence: NOAA GTG forecast (eddy dissipation rate) from the WAFS 0.25\u00b0 grids, "
                "cut along a great-circle track.",
    }


def cmd_list(args):
    now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    now -= timedelta(hours=now.hour % 6)
    for k in range(8):
        cyc = now - timedelta(hours=6 * k)
        url, files = list_cycle(cyc, args.base_url)
        if not files:
            continue
        fhr = min(files)
        full = url + files[fhr]
        print(f"Run {cyc:%Y-%m-%d %HZ} at {url}")
        print(f"Forecast hours: {', '.join(str(h) for h in sorted(files))}")
        recs = parse_idx(http_get(full + ".idx").decode("utf-8", "replace"))
        by_var = {}
        for r in recs:
            by_var.setdefault((r.var, r.desc.split(":")[0]), []).append(r.level)
        print(f"Records in {files[fhr]}:")
        for (var, desc), levs in sorted(by_var.items()):
            print(f"  {var:10s} {desc:24s} {len(levs):3d} levels: {', '.join(levs[:6])}{' ...' if len(levs) > 6 else ''}")
        return
    raise SystemExit("Couldn't find any WAFS 0.25-degree files on NOMADS. Try --base-url.")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--from", dest="origin", default="SYD")
    ap.add_argument("--to", dest="dest", default="HKG")
    ap.add_argument("--dep", help="scheduled departure with time zone, e.g. 2026-12-12T22:20+11:00")
    ap.add_argument("--duration", default="9h", help="flight time, e.g. 9h, 9h05, 545m")
    ap.add_argument("--flight", default="", help="label shown on the page, e.g. CX138")
    ap.add_argument("--cruise-fl", type=float, default=370)
    ap.add_argument("--climb-min", type=float, default=25)
    ap.add_argument("--descent-min", type=float, default=30)
    ap.add_argument("--step-min", type=float, default=5)
    ap.add_argument("--corridor-km", type=float, default=40,
                    help="take the highest value within this distance of the track (0 = nearest point)")
    ap.add_argument("--thresholds", default="", help="light,moderate,severe EDR (default 0.10,0.20,0.45)")
    ap.add_argument("--window-hours", type=float, default=0,
                    help="write the whole route for the next N hours instead of one flight, so the page "
                         "can show any flight between the two airports (GFS source only); "
                         "--dep, --duration and --flight then just set the page's starting flight")
    ap.add_argument("--source", choices=("gfs", "wafs"), default="gfs",
                    help="gfs: estimate from GFS winds (default). wafs: NOAA's GTG grids, "
                         "which left NOMADS in 2024 and now need a WIFS account")
    ap.add_argument("--edr-var", default=r"EDPARM|EDR|TURB", help="regex for turbulence variable names")
    ap.add_argument("--cb-var", default=r"^CB", help="regex for storm-cloud variable names ('' to skip)")
    ap.add_argument("--base-url", default=None, help="NOMADS directory template with {ymd} and {hh}")
    ap.add_argument("--calibrate", action="store_true", help=argparse.SUPPRESS)
    ap.add_argument("--out", default="_site/data/latest.json")
    ap.add_argument("--list", action="store_true", help="show what the newest WAFS file contains")
    args = ap.parse_args(argv)

    if args.list:
        return cmd_list(args)
    if args.calibrate:
        return calibrate()
    a, b = parse_place(args.origin), parse_place(args.dest)
    if args.window_hours > 0:
        if args.source != "gfs":
            ap.error("--window-hours needs --source gfs")
        return route_file(args, a, b, parse_thresholds(args.thresholds))
    if not args.dep:
        ap.error("--dep is required (or use --window-hours)")
    dep = parse_time(args.dep)
    dur = parse_duration(args.duration)
    arr = dep + timedelta(minutes=dur)
    thr = parse_thresholds(args.thresholds)
    track = build_track((a["lat"], a["lon"]), (b["lat"], b["lon"]), dur, args.step_min,
                        args.cruise_fl, args.climb_min, args.descent_min)
    win = route_window(track)

    log(f"{args.flight or 'Flight'} {a['code']}->{b['code']}  {dep:%Y-%m-%d %H:%MZ} to {arr:%H:%MZ}  "
        f"({gc_km((a['lat'], a['lon']), (b['lat'], b['lon'])):.0f} km)")
    src = collect_gfs(dep, arr, win) if args.source == "gfs" else collect_wafs(dep, arr, win, args)
    cycle, cov = src["cycle"], src["coverage"]

    levels_hpa, points = sample_track(track, dep, src["edr_fields"], src["cb_fields"], args.corridor_km)
    levels_fl = [round(hpa_to_fl(p)) for p in levels_hpa]
    out = {
        "version": 1,
        "flight": args.flight,
        "from": a, "to": b,
        "dep_utc": dep.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "duration_min": round(dur, 1),
        "cruise_fl": args.cruise_fl,
        "corridor_km": args.corridor_km,
        "thresholds": thr,
        "levels_fl": levels_fl,
        "levels_hpa": levels_hpa,
        "points": points,
        "source": {
            "kind": src["kind"],
            "provider": src["provider"],
            "note": src["note"],
            "run_utc": cycle.strftime("%Y-%m-%dT%HZ"),
            "coverage": round(cov, 3),
            "files": src["files"],
            "edr_vars": src["edr_vars"],
            "cb_vars": src["cb_vars"],
        },
        "generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w") as f:
        json.dump(out, f, separators=(",", ":"))
    summarise(out)
    log(f"Wrote {args.out} ({os.path.getsize(args.out) / 1024:.0f} KB)")


def summarise(out):
    """Print the rough patches at the planned altitude."""
    thr, lv = out["thresholds"], out["levels_fl"]

    def at(p):
        if not p["fl"] or not lv:
            return None
        j = min(range(len(lv)), key=lambda k: abs(lv[k] - p["fl"]))
        return p["edr"][j]

    worst = [(p["t"], at(p)) for p in out["points"]]
    rough = [(t, v) for t, v in worst if v is not None and v >= thr["moderate"]]
    if rough:
        log(f"Moderate or worse at planned altitude: {len(rough)} of {len(worst)} samples, "
            f"first at +{int(rough[0][0] // 60)}h{int(rough[0][0] % 60):02d}")
    else:
        top = max((v for _, v in worst if v is not None), default=None)
        log("No moderate or worse turbulence at the planned altitude"
            + (f" (peak EDR {top:.2f})." if top is not None else "."))


if __name__ == "__main__":
    main()
