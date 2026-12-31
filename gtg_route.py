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
  python gtg_route.py --from LHR --to SIN --window-hours 96 --out latest.json
      # the whole route for 4 days; pick the flight on the page
  python gtg_route.py --from LHR --to SIN --dep 2030-01-15T21:00+00:00 \\
      --duration 13h --flight XX123 --out latest.json      # one flight only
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

# The official WAFS forecast, as the map images on aviationweather.gov/wafs. The grids
# themselves need a WIFS account; these pictures of them are public. Web Mercator,
# 900x600, one image per flight level and forecast hour (F06 to F48, every 3 hours).
WAFS_IMG = "https://aviationweather.gov/data/products/wafs/{ymd}/{hh}/{ymd}_{hh}_F{fhr:02d}_wafs_{prod}_m.png"
WAFS_LEVELS = {140: "595_edr", 180: "506_edr", 240: "393_edr", 270: "344_edr",
               300: "301_edr", 340: "250_edr", 390: "197_edr", 450: "148_edr"}
WAFS_CB = "whole_cbhe"
WAFS_SIZE, WAFS_LAT, WAFS_LON = (900, 600), 75.940536, 179.983902
WAFS_HOURS = range(6, 49, 3)
# EDR x 100 along the colour scale, from the legend on that page. The images use steps
# of 2 between these anchors, and draw nothing below 14.
WAFS_EDR_RAMP = [((204, 255, 255), 10), ((204, 255, 0), 20), ((255, 204, 0), 30), ((255, 153, 0), 40),
                 ((255, 102, 0), 50), ((255, 0, 0), 60), ((204, 0, 0), 70), ((153, 0, 0), 80),
                 ((102, 0, 0), 90), ((77, 0, 0), 100)]
WAFS_MIN = 0.14         # the lowest EDR the images show
# The estimate is rescaled to the official forecast: ln(official) = a + b * ln(estimate),
# fitted by matching their distributions wherever a run has both (fit_to_official).
# These are the values used when a run has no official images to fit to.
EST_TO_WAFS = (0.215, 0.946)   # worldwide, 9 Dec 2026, six forecast times
# Storm-cloud (cumulonimbus) extent is a grey scale with no legend. Light to dark is
# taken as a little to complete cover.
WAFS_CB_RAMP = [((204, 204, 204), 20), ((102, 102, 102), 100)]

FILE_RE = re.compile(r'href="(?:[^"]*/)?([^"/]*?wafs[^"/]*?0p25[^"/]*?\.grib2)"', re.I)
FHR_RE = re.compile(r"f(\d{2,3})\D*\.grib2$", re.I)
LEVEL_RE = re.compile(r"^\s*(\d+(?:\.\d+)?)\s*mb\s*$", re.I)
UA = "wtd-gtg-route/1.0 (+https://github.com/ryanlleung/wtd)"

# EDR categories (m^(2/3) s^-1). ICAO-style: moderate from 0.20, severe from 0.45.
# Light starts at 0.14 because that is the lowest value the official maps show, so
# every category boundary is official data when the flight is inside the official forecast.
DEFAULT_THRESHOLDS = {"light": 0.14, "moderate": 0.20, "severe": 0.45}


def log(*a):
    print(*a, file=sys.stderr, flush=True)


# --------------------------------------------------------------------------- HTTP

def http_get(url, rng=None, timeout=90, tries=4):
    """GET a URL (optionally a byte range). Tries again after a busy or broken answer, waiting longer
    each time (or as long as the server asks, up to 30 s)."""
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
            err, ask = e, (e.headers or {}).get("Retry-After") or ""
            if k + 1 < tries and ask.isdigit():
                time.sleep(min(30, int(ask)))
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError, http.client.HTTPException) as e:
            err = e
        if k + 1 < tries:
            time.sleep(2 * 2 ** k)
    raise RuntimeError(f"GET {url} failed: {err}")


def http_exists(url, tries=3):
    for k in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, method="HEAD", headers={"User-Agent": UA}), timeout=30) as r:
                return r.status == 200
        except urllib.error.HTTPError as e:
            if e.code in (403, 404):
                return False
        except Exception:
            pass
        if k + 1 < tries:
            time.sleep(2 * 2 ** k)
    return False


# -------------------------------------------------------- the copy already on the site

def code_id():
    """This script's own fingerprint: files on the site made by another version aren't mixed with new ones."""
    import hashlib
    with open(os.path.abspath(__file__), "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()[:12]


def site_index(site, folder):
    """The index.json the site has published in data/<folder>, or None: no answer, or made by another version."""
    if not site:
        return None
    try:
        ix = json.loads(http_get(f"{site.rstrip('/')}/data/{folder}/index.json?t={int(time.time())}", timeout=30, tries=2))
        return ix if ix.get("code") == code_id() else None
    except Exception:
        return None


def site_file(site, folder, name, out_dir, check=lambda body: True):
    """Copy one published file as it stands. False if it doesn't arrive whole."""
    try:
        body = http_get(f"{site.rstrip('/')}/data/{folder}/{name}", timeout=60, tries=2)
        if not check(body):
            return False
    except Exception:
        return False
    with open(os.path.join(out_dir, name), "wb") as f:
        f.write(body)
    return True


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


# ------------------------------------ the official WAFS forecast, from NOAA's map images

class WafsMapError(Exception):
    pass


def ramp_value(rgb, ramp, tol=30.0):
    """Where a colour sits on a piecewise-linear colour scale. White is 0.
    None if it is further than tol from the scale."""
    if tuple(rgb) == (255, 255, 255):
        return 0.0
    best = None
    for (c0, v0), (c1, v1) in zip(ramp, ramp[1:]):
        d = [b - a for a, b in zip(c0, c1)]
        t = sum((x - a) * k for x, a, k in zip(rgb, c0, d)) / sum(k * k for k in d)
        t = min(1.0, max(0.0, t))
        err = sum((a + t * k - x) ** 2 for x, a, k in zip(rgb, c0, d))
        if best is None or err < best[0]:
            best = (err, v0 + t * (v1 - v0))
    return best[1] if best[0] < tol * tol else None


def decode_wafs_png(data, ramp, name="image"):
    """PNG bytes -> 600x900 array of scale values (0 where nothing is drawn)."""
    import io
    import numpy as np
    from PIL import Image
    try:
        im = Image.open(io.BytesIO(data))
        im.load()
    except Exception as e:
        raise WafsMapError(f"{name}: not a readable image ({e})") from None
    if im.size != WAFS_SIZE:
        raise WafsMapError(f"{name}: size {im.size}, expected {WAFS_SIZE}")
    a = np.asarray(im.convert("RGBA")).astype(np.uint32)
    packed = (a[..., 0] << 16) | (a[..., 1] << 8) | a[..., 2]
    packed[a[..., 3] < 128] = 0xFFFFFF
    uniq, inv = np.unique(packed, return_inverse=True)
    vals = []
    for c in uniq:
        v = ramp_value((int(c) >> 16, (int(c) >> 8) & 255, int(c) & 255), ramp)
        if v is None:
            raise WafsMapError(f"{name}: colour #{int(c):06x} is not on the expected scale")
        vals.append(v)
    return np.array(vals, "float32")[inv.reshape(packed.shape)]


def wafs_pixels(lats, lons):
    """Row and column of the map image for each point of a lat/lon grid; -1 outside it."""
    import numpy as np
    w, h = WAFS_SIZE
    merc = lambda la: np.log(np.tan(np.pi / 4 + np.radians(la) / 2))
    lats, lons = np.asarray(lats, float), np.asarray(lons, float)
    lo = (lons + 180) % 360 - 180
    col = np.clip(np.floor((lo + WAFS_LON) / (2 * WAFS_LON) * w), 0, w - 1).astype(int)
    top = merc(WAFS_LAT)
    row = np.floor((top - merc(np.clip(lats, -89, 89))) / (2 * top) * h).astype(int)
    row[(np.abs(lats) > WAFS_LAT) | (row < 0) | (row >= h)] = -1
    return row, col


def wafs_on_grid(img, lats, lons):
    import numpy as np
    row, col = wafs_pixels(lats, lons)
    out = img[np.ix_(np.maximum(row, 0), col)].astype("float32")
    out[row < 0, :] = np.nan
    return out


def wafs_runs(valid, now):
    """(run, forecast hour) pairs that could hold a valid time, newest run first."""
    c = now.replace(minute=0, second=0, microsecond=0)
    c -= timedelta(hours=c.hour % 6)
    out = []
    for k in range(5):
        run = c - timedelta(hours=6 * k)
        fhr = (valid - run).total_seconds() / 3600
        if fhr in WAFS_HOURS:
            out.append((run, int(fhr)))
    return out


def wafs_url(run, fhr, prod):
    return WAFS_IMG.format(ymd=run.strftime("%Y%m%d"), hh=run.strftime("%H"), fhr=fhr, prod=prod)


def fetch_wafs_levels(run, fhr):
    """One run's 8 level maps for one forecast hour: {flight level: EDR, 0 where the image
    shows nothing}, or None if the run doesn't have them (yet), or has one that can't be read."""
    from concurrent.futures import ThreadPoolExecutor
    try:
        with ThreadPoolExecutor(4) as ex:
            raw = list(ex.map(lambda prod: http_get(wafs_url(run, fhr, prod), timeout=40, tries=4), WAFS_LEVELS.values()))
    except Exception:
        return None
    edr = {}
    for (fl, prod), data in zip(WAFS_LEVELS.items(), raw):
        try:
            v = decode_wafs_png(data, WAFS_EDR_RAMP, prod)
        except WafsMapError as e:             # one bad image: the run before stands in, and the log says so
            print(f"::warning title=NOAA map not read::{run:%d %b %HZ} +{fhr} h {e}", flush=True)
            return None
        edr[fl] = (v + 1) / 100 * (v >= WAFS_MIN * 100 - 0.5)        # the middle of each step of 2
    return edr


def fetch_wafs_images(valid, now=None, floor=None):
    """The official forecast for one valid time as the maps' own 600x900 pixels:
    ({flight level: EDR, 0 where the image shows nothing}, storm cover or None, run). None if no run has it
    (or none from the run `floor` on)."""
    now = now or datetime.now(timezone.utc)
    for run, fhr in wafs_runs(valid, now):
        if floor and run < floor:
            break
        url = lambda prod: wafs_url(run, fhr, prod)
        edr = fetch_wafs_levels(run, fhr)
        if edr is None:
            continue                      # this run doesn't have the hour (yet); try an older one
        cb = None
        try:
            cb = decode_wafs_png(http_get(url(WAFS_CB), timeout=40, tries=4), WAFS_CB_RAMP, WAFS_CB) / 100
        except Exception:
            pass                          # the storm image comes later than the others
        return edr, cb, run
    return None


def fetch_wafs_hour(valid, lats, lons, now=None):
    """fetch_wafs_images on a lat/lon grid (NaN outside the maps)."""
    got = fetch_wafs_images(valid, now)
    if got is None:
        return None
    edr, cb, run = got
    return ({fl: wafs_on_grid(v, lats, lons) for fl, v in edr.items()},
            None if cb is None else wafs_on_grid(cb, lats, lons), run)


MIRROR_NO_DATA = 255


def edr_category(edr, thr=DEFAULT_THRESHOLDS):
    """0 smooth, 1 light, 2 moderate, 3 severe, for an array of EDR."""
    import numpy as np
    return np.digitize(edr, [thr["light"], thr["moderate"], thr["severe"]]).astype("uint8")


def grow(a, r=2):
    """The largest value within r pixels (a square), for comparing two runs without counting
    patches that only moved a pixel or two (the map's pixels are about 40 km)."""
    import numpy as np
    p = np.pad(a, ((r, r), (r, r)), mode="wrap")   # across, the map's two edges meet at the date line
    out = a.copy()
    for d in range(2 * r + 1):
        np.maximum(out, p[r:-r, d:d + a.shape[1]] if d < 2 * r else p[r:-r, d:], out=out)
    p = np.pad(out, r, mode="edge")
    res = out.copy()
    for d in range(2 * r + 1):
        np.maximum(res, p[d:d + a.shape[0], r:-r] if d < 2 * r else p[d:, r:-r], out=res)
    return res


def mirror_tile(edr, cb, prev=None, low=None):
    """One valid time as a single grey image: the levels in edr (the official 8, or with BETWEEN's
    11) stacked top to bottom, then
    the storm cover, then a plane a level comparing NOAA's previous run (6 h older) for the same
    time. Pixel value = EDR * 100 (or cover in percent); 255 = no storm image. In the
    comparison planes, 1 + the previous run's category (1 smooth, 2 light, 3 moderate,
    4 severe) where the two really differ, else 0: where this run has rough air and the
    previous one had nothing as rough within 2 pixels (about 80 km), the previous run's
    worst there; where the previous run had rougher air with nothing as rough in this one
    within 2 pixels, its category. A patch that only moved a pixel or two isn't counted,
    which keeps these planes nearly empty (comparing pixel by pixel made the files 70%
    bigger). The page draws the first kind paler ("less sure") and the second as "could
    be bumpy".

    With low = low_tiles(...) (WTD's estimate from GFS below the official maps), its
    LOW_LEVELS go first, so the levels run LOW_LEVELS, then edr's; their comparison
    planes say 1 (the run before had it smooth) everywhere, so the page draws
    all of the estimate as "less sure"; then come the cloud and icing planes for WX_LEVELS
    and the weather at the ground (low_fields)."""
    import numpy as np
    tiles = ([low[0][fl] for fl in LOW_LEVELS] if low else []) + [np.clip(np.rint(edr[fl] * 100), 0, 200) for fl in sorted(edr)]
    tiles.append(np.full(tiles[0].shape, MIRROR_NO_DATA) if cb is None else np.clip(np.rint(cb * 100), 0, 100))
    if low:
        tiles += [np.ones(tiles[0].shape) for fl in LOW_LEVELS]   # one run each: "the run before had it smooth"
    for fl in sorted(edr):
        if prev is None:
            tiles.append(np.zeros(tiles[0].shape))
        else:
            now_c, was = edr_category(edr[fl]), edr_category(prev[fl])
            was_g, now_g = grow(was), grow(now_c)
            tiles.append(np.where((now_c > 0) & (was_g < now_c), was_g + 1, np.where(was > now_g, was + 1, 0)))
    if low:
        tiles += [low[1][fl] for fl in WX_LEVELS] + [low[2]]
    return np.concatenate(tiles).astype("uint8")


def encode_runs(a):
    """A uint8 array as runs of equal, non-zero values (zeros are implied): u32 run count,
    u32 and u32 byte lengths of the two varint lists, the gaps of zeros before each run,
    the run lengths, then one byte per run for its value. Little-endian."""
    import struct
    import numpy as np
    a = np.ascontiguousarray(a).ravel()
    edge = np.flatnonzero(np.diff(a.astype(np.int16)) != 0) + 1
    starts = np.concatenate([[0], edge]); ends = np.concatenate([edge, [a.size]])
    keep = a[starts] != 0
    starts, ends = starts[keep], ends[keep]
    gaps = starts - np.concatenate([[0], ends[:-1]])

    def varint(x):
        out = bytearray()
        for v in x.tolist():
            while v >= 128:
                out.append((v & 127) | 128)
                v >>= 7
            out.append(v)
        return bytes(out)
    g, n = varint(gaps), varint(ends - starts)
    return struct.pack("<III", len(starts), len(g), len(n)) + g + n + a[starts].astype("uint8").tobytes()


def decode_runs(body, size):
    """encode_runs undone (the page does the same in readTile)."""
    import struct
    import numpy as np
    count, lg, ln = struct.unpack_from("<III", body)
    b = np.frombuffer(body, "uint8")

    def varints(x):
        last = x < 128                       # each number ends with a byte below 128
        first = np.concatenate([[0], np.flatnonzero(last)[:-1] + 1]).astype(np.int64)
        place = np.arange(x.size) - np.repeat(first, np.diff(np.concatenate([first, [x.size]])))
        return np.add.reduceat((x & 127).astype(np.int64) << (7 * place), first)
    if not count:
        return np.zeros(size, "uint8")
    gap, n = varints(b[12:12 + lg]), varints(b[12 + lg:12 + lg + ln])
    val = b[12 + lg + ln:12 + lg + ln + count]
    lens = np.stack([gap, n], 1).ravel()     # zeros, run, zeros, run, ...
    out = np.repeat(np.stack([np.zeros_like(val), val], 1).ravel(), lens)
    return np.concatenate([out, np.zeros(max(0, size - out.size), "uint8")])


def save_mirror_tile(out_dir, valid, run, edr, cb, prev=None, low=None, between=""):
    """Write one valid time for the page: mirror_tile as runs (encode_runs), gzipped.
    Named by valid time and run, so a file never changes once written and the page's
    service worker can keep it. The browser unzips it natively and fills the runs in
    place, about ten times faster than reading back a PNG through a canvas, and the file
    is a little smaller than the PNG was. Returns the file name: "s" in it once the storm
    image was there, "c" once the previous run was compared, so a file that gains either
    gets a new name (a phone keeps a file by name and would never fetch it again); "g"
    once it has the levels below the official maps (WTD's estimate from GFS). between: "m" with the
    levels of BETWEEN, "l" when those are plain lines for lack of GFS, "b" learned ones, "f" with where
    flights were really shaken learned in too (bump_levels)."""
    import gzip
    name = f"{valid:%Y%m%d%H}_{run:%Y%m%d%H}{'s' if cb is not None else ''}{'c' if prev is not None else ''}{'g' if low else ''}{between}.gz"
    with open(os.path.join(out_dir, name), "wb") as f:
        f.write(gzip.compress(encode_runs(mirror_tile(edr, cb, prev, low)), 9, mtime=0))
    return name


def parse_run(text):
    return datetime.strptime(text, "%Y-%m-%dT%HZ").replace(tzinfo=timezone.utc)


def improves(valid, now, have=None, exists=http_exists):
    """Whether NOAA has something better for one valid time than the published copy (its entry in index.json):
    a newer run, or the storm image or the run before that it still lacked."""
    first = next(iter(WAFS_LEVELS.values()))
    for run, fhr in wafs_runs(valid, now):
        if have and run <= parse_run(have["run"]):
            return run == parse_run(have["run"]) and (
                not have["storms"] and exists(wafs_url(run, fhr, WAFS_CB))
                or not have["prev_run"] and fhr + 6 in WAFS_HOURS and exists(wafs_url(run - timedelta(hours=6), fhr + 6, first)))
        if exists(wafs_url(run, fhr, first)):
            return True
    return False


# ---------- the heights between the official maps' levels
# Straight lines between levels 4,000 to 6,000 ft apart lose much of the rough air between them, which is thin. NOAA's
# GFS has the wind in between, so the official maps say how rough and GFS how that changes on the way: the line between
# the two maps, plus BETWEEN_GAIN of what WTD's own estimate has there beyond a line between its own values. Tried on
# official levels left out (tools/interpolation, Dec 2026).
BETWEEN = {320: 275, 363: 225, 414: 175}         # flight level -> GFS pressure level
BETWEEN_BY = {300: 300, 340: 250, 390: 200, 450: 150}   # the official levels either side, the same
BETWEEN_GAIN, BETWEEN_SMOOTH = 0.75, 3           # the estimate averaged over 3 x 3 pixels first: it is patchier than the maps
CALM = 0.12             # what a blank place on the official maps (below 0.14) counts as; CALM in site/app.js


def fetch_between(run, fhr, want=None, parts=True):
    """WTD's estimate and what it is made of at BETWEEN and BETWEEN_BY (or want) for one GFS file, on the maps' pixels:
    ({FL: 600x900}, {FL: [BETWEEN_PARTS, 600, 900]}); parts False: the estimate only."""
    import numpy as np
    want = want or {**BETWEEN, **BETWEEN_BY}
    hpa = range(min(want.values()) - 25, max(want.values()) + 26, 25)
    ymd, hh, err = run.strftime("%Y%m%d"), run.strftime("%H"), None
    pick = [PREDICTORS.index(n) for n in BETWEEN_PARTS]
    for m in GFS_MIRRORS:
        try:
            with tempfile.TemporaryDirectory() as tmp:
                pairs = []
                for t in GFS_FILES:
                    pairs += fetch_gfs_file(m.format(ymd=ymd, hh=hh) + t.format(hh=hh, fhr=fhr), Window(-90, 90, 0, 359.75), tmp, hpa)
            edr, _, made = gfs_hour_fields(pairs, want_predictors=True) if parts else (*gfs_hour_fields(pairs), None)
            on = lambda p, a: gfs_on_wafs(np.nan_to_num(a if edr[p].lats[0] > edr[p].lats[-1] else a[::-1])[:, :1440])
            return ({fl: on(p, edr[p].data) for fl, p in want.items()},
                    {fl: np.stack([on(p, made[p][k]) for k in pick]).astype("float32") for fl, p in want.items()} if parts else {})
        except Exception as e:
            err = e
    raise WafsMapError(f"GFS {run:%d %b %HZ} +{fhr} h: {err}")


def between(lo, hi, w, est=None):
    """A level a share w of the way from the official map lo to hi, as the maps show it (0 below WAFS_MIN, steps
    of 0.02). est: the estimate at (lo, the level, hi), fitted to the maps; without it a plain line."""
    return between_step(between_line(lo, hi, w, est))


def between_line(lo, hi, w, est=None):
    import numpy as np
    if est is None:
        return np.where(lo > 0, lo, CALM) * (1 - w) + np.where(hi > 0, hi, CALM) * w
    e0, em, e1 = est
    full = lambda o, e: np.where(o > 0, o, np.minimum(e, WAFS_MIN - 0.01))
    return full(lo, e0) * (1 - w) + full(hi, e1) * w + BETWEEN_GAIN * (em - e0 * (1 - w) - e1 * w)


def between_step(v):
    import numpy as np
    step = np.floor(np.round(v / 0.02, 4))
    return np.where(v >= WAFS_MIN - 1e-6, np.minimum(step * 0.02 + 0.01, EDR_MAX), 0).astype("float32")


# Better than the rule above: a model learned from the maps themselves (tools/learn_between.py), each inner level held back
# and worked out from the ones either side. It answers with the EDR to expect; cuts turn that into the maps' steps, so that as
# much is rough as on the maps. Without a model (lightgbm missing, nothing published yet) the rule stands.
LEVEL_HPA = {240: 400, 270: 350, 300: 300, 340: 250, 390: 200, 450: 150, **BETWEEN}
BETWEEN_LOW = 0.10      # what a blank place counts as when learning
BETWEEN_PARTS = ("ellrod1", "brown2", "frontRi", "shear", "deformation", "stability", "speed", "theta_gradient",
                 "divergence", "vorticity", "mountain_wave", "storm")
BETWEEN_INPUTS = ("rule", "line", "below", "above", "below max", "below mean", "above max", "above mean", "rule max 5", "rule mean 5",
                  "line mean 9", "next below", "next above", "est", "est mean 7", "est below", "est above", "share", "gap", "latitude",
                  *("p " + n for n in BETWEEN_PARTS), *("d below " + n for n in BETWEEN_PARTS[:8]), *("d above " + n for n in BETWEEN_PARTS[:8]))


def wafs_lats():
    """Latitude of each row of the maps' pixels."""
    import numpy as np
    top = math.log(math.tan(math.pi / 4 + math.radians(WAFS_LAT) / 2))
    return np.degrees(2 * np.arctan(np.exp(top - (np.arange(WAFS_SIZE[1]) + 0.5) / WAFS_SIZE[1] * 2 * top)) - np.pi / 2)


def spread(a, k, biggest=False):
    """The mean (or largest) of k x k pixels round each, across 180 degrees too."""
    import numpy as np
    r = k // 2
    for ax in (0, 1):
        q = np.pad(a, ((r, r), (0, 0)), mode="edge") if ax == 0 else np.pad(a, ((0, 0), (r, r)), mode="wrap")
        n, cut = a.shape[ax], lambda i: q[i:i + a.shape[0]] if ax == 0 else q[:, i:i + a.shape[1]]
        out = cut(0).copy()
        for i in range(1, k):
            np.maximum(out, cut(i), out=out) if biggest else np.add(out, cut(i), out=out)
        a = out if biggest else out / k
    return a


def between_inputs(edr, est, parts, fl):
    """What the model sees for level fl, [pixels, BETWEEN_INPUTS]. edr: the official levels (fl itself isn't looked at);
    est: fit_between(...); parts: from fetch_between."""
    import numpy as np
    lev = [x for x in sorted(edr) if x >= 180 and x != fl]
    a, b = max(x for x in lev if x < fl), min(x for x in lev if x > fl)
    lo, hi, w = edr[a], edr[b], (fl - a) / (b - a)
    two, top = edr[max([x for x in lev if x < a], default=a)], edr[min([x for x in lev if x > b], default=b)]
    rule, line = between_line(lo, hi, w, (est[a], est[fl], est[b])), between_line(lo, hi, w)
    shape = lo.shape
    rows = [rule, line, lo, hi, spread(lo, 3, True), spread(lo, 3), spread(hi, 3, True), spread(hi, 3), spread(rule, 5, True), spread(rule, 5),
            spread(line, 9), two, top, est[fl], spread(est[fl], 7), est[a], est[b], np.full(shape, w), np.full(shape, b - a),
            np.repeat(np.abs(wafs_lats())[:, None], shape[1], 1), *parts[fl]]
    rows += [parts[fl][k] - parts[x][k] for x in (a, b) for k in range(8)]
    return np.stack([r.ravel() for r in rows], 1).astype("float32")


def between_values(p, cuts):
    """The model's answers as the maps show EDR. cuts: [[EDR, the answer from which it is shown], ...]."""
    import numpy as np
    at = np.searchsorted(np.maximum.accumulate([c for _, c in cuts]), p, side="right")
    return np.array([0.0] + [v for v, _ in cuts], "float32")[at]


def fit_between(est, edr):
    """The estimate at every level, rescaled to the official maps where both have one."""
    import numpy as np
    a, b = [np.stack([x[fl][::3, ::3] for fl in BETWEEN_BY]).ravel() for x in (est, edr)]
    fit = fit_to_official(a, b)
    return {fl: smooth(rescale_values(e, fit), BETWEEN_SMOOTH).astype("float32") for fl, e in est.items()}


def learned_level(model, X):
    """A level as the maps would show it, from its inputs. model: (booster, cuts)."""
    import numpy as np
    out, some = np.zeros(len(X), "float32"), X[:, BETWEEN_INPUTS.index("rule max 5")] >= 0.11   # nothing near: blank, and no need to ask
    if some.any():
        out[some] = between_values(model[0].predict(X[some]), model[1])
    return out


def between_model(site):
    """The published model of tools/learn_between.py, or None."""
    import gzip
    try:
        import lightgbm
        get = lambda name: http_get(f"{site.rstrip('/')}/data/model/{name}", timeout=60, tries=2)
        ix = json.loads(get("index.json"))
        if ix["inputs"] != list(BETWEEN_INPUTS):
            return None
        return lightgbm.Booster(model_str=gzip.decompress(get("model.txt.gz")).decode()), ix["cuts"]
    except Exception as e:
        log(f"  no model for the levels between the maps' own, so the rule: {e}")
        return None


def add_between(edr, est=None, parts=None, model=None):
    """The official levels and those of BETWEEN. est: fit_between(...) or None; with parts and a model the learned way."""
    out = dict(edr)
    if est and model:
        for fl in BETWEEN:
            out[fl] = learned_level(model, between_inputs(edr, est, parts, fl)).reshape(est[fl].shape)
        return dict(sorted(out.items()))
    for fl in BETWEEN:
        a, b = max(x for x in edr if x < fl), min(x for x in edr if x > fl)
        out[fl] = between(edr[a], edr[b], (fl - a) / (b - a), est and (est[a], est[fl], est[b]))
    return dict(sorted(out.items()))


# ---------- where airliners were really shaken
# A model learned from 11 months of flights and pilots' reports (tools/learn_old.py, tools/learn_bumps.py) says where the rough air is
# from FL240 up, from the official maps and WTD's GFS estimate together, and is mixed with the official maps. It is never told the place.
BUMP_LEVELS = (240, 270, 300, 320, 340, 363, 390, 414, 450)
BUMP_ALL = ("official", "official max 3", "official mean 7", "official below", "official above", "official worst", "est", "est mean 5", "est below", "est above",
            *("p " + n for n in BETWEEN_PARTS), *("mean " + n for n in ("ellrod1", "brown2", "frontRi", "deformation", "mountain_wave", "storm")))     # what is kept of each day
SEVERE = 0.45
BUMP_MAP = 0.25         # the official maps' own say in the mix (BumpMix)


def official_at(edr, fl):
    """The official maps at any level, a plain line between two of them; blank counts as CALM."""
    import numpy as np
    full = lambda x: np.where(edr[x] > 0, edr[x], CALM)
    if fl in edr:
        return full(fl).astype("float32")
    a, b = max(x for x in edr if x < fl), min(x for x in edr if x > fl)
    return (full(a) + (full(b) - full(a)) * (fl - a) / (b - a)).astype("float32")


def bump_inputs(edr, est, parts, fl, names=BUMP_ALL):
    """What the model sees for level fl, [pixels, names]. edr: the official levels; est, parts: from fetch_between(..., LEVEL_HPA)."""
    import numpy as np
    k, own, p = BUMP_LEVELS.index(fl), official_at(edr, fl), dict(zip(BETWEEN_PARTS, parts[fl]))
    lo, hi = BUMP_LEVELS[max(k - 1, 0)], BUMP_LEVELS[min(k + 1, len(BUMP_LEVELS) - 1)]
    made = {"official": lambda: own, "official max 3": lambda: spread(own, 3, True), "official mean 7": lambda: spread(own, 7), "official below": lambda: official_at(edr, lo),
            "official above": lambda: official_at(edr, hi), "official worst": lambda: np.max([official_at(edr, x) for x in WAFS_LEVELS if x >= 240], 0),
            "est": lambda: est[fl], "est mean 5": lambda: spread(est[fl], 5), "est below": lambda: est[lo], "est above": lambda: est[hi]}
    get = lambda n: made[n]() if n in made else p[n[2:]] if n[:2] == "p " else spread(p[n[5:]], 7)
    return np.stack([get(n).ravel() for n in names], 1).astype("float32")


class BumpMix:
    """The learned model and the official maps mixed: how rough each says a place is among all places flown, as log odds, `share` to the maps.
    Without a say of their own the maps' Met Office half would be lost where the model, learned on NOAA's half, says little (East Asia)."""
    def __init__(self, booster, mix, share=None):
        self.share = BUMP_MAP if share is None else share
        self.booster, self.mix = booster, mix        # mix: {"official", "learned": [the values, their log odds]}

    def predict(self, x, raw_score=True):
        return self.of(x[:, 0], self.booster.predict(x, raw_score=True))

    def of(self, official, learned):
        import numpy as np
        return self.share * np.interp(official, *self.mix["official"]) + (1 - self.share) * np.interp(learned, *self.mix["learned"])


def bump_model(site):
    """The published model of tools/learn_bumps.py, or None: then the official maps stand as they are."""
    import gzip
    try:
        import lightgbm
        get = lambda name: http_get(f"{site.rstrip('/')}/data/bumps/{name}", timeout=60, tries=2)
        ix = json.loads(get("index.json"))
        if not ix.get("better") or ix["inputs"] != list(BUMP_ALL):
            return None
        return BumpMix(lightgbm.Booster(model_str=gzip.decompress(get("model.txt.gz")).decode()), ix["mix"], ix["map"]), ix["cuts"]
    except Exception as e:
        log(f"  no model from flights, so the official maps as they are: {e}")
        return None


def bump_levels(edr, est, parts, model, step=1):
    """The levels from FL240 up as the model has them, in the official maps' steps. edr: the official levels; est, parts: fetch_between(..., LEVEL_HPA).
    Severe stays exactly where the official maps have it: too few flights and reports to learn it from.
    step 2 asks for every other pixel only, four times as fast: enough for the run before, which is compared within two pixels anyway (grow)."""
    import numpy as np
    shape, out = edr[340].shape, {}
    calm = np.max([edr[x] for x in WAFS_LEVELS if x >= 240], 0) <= 0
    for k, fl in enumerate(BUMP_LEVELS):
        near = np.max([est[x] for x in BUMP_LEVELS[max(k - 1, 0):k + 2]], 0)
        ask = (~calm | (near >= 0.10))[::step, ::step]           # elsewhere it says smooth all but 1 time in 10,000; saves half the time
        x = bump_inputs(edr, est, parts, fl).reshape(*shape, -1)[::step, ::step][ask]
        v = np.zeros(ask.shape, "float32")
        if len(x):
            v[ask] = between_values(model[0].predict(x, raw_score=True), model[1])
        own, v = official_at(edr, fl), np.repeat(np.repeat(v, step, 0), step, 1)[:shape[0], :shape[1]]
        out[fl] = np.where(own >= SEVERE, own, np.minimum(v, SEVERE - 0.02)).astype("float32")
    return out


# ---------- how the rough air moves from one map to the next
# Between two maps three hours apart a patch travels; fading one map into the other made narrow patches vanish half way.
# For a node every 6 degrees, the shift of its surroundings (EDR above calm summed over the official heights, a degree a
# cell) that fits the next map best, up to 8 degrees along (more towards the poles, 4 degrees' worth at least) and 3 up,
# a short one preferred; then evened out between the nodes. The page moves the patches along it (flow in index.json).
FLOW_NODE, FLOW_LAT = 6, 75


def flow_sum(tile, levels):
    """EDR x 100 above calm over the levels (indices of planes) of a mirror file: a degree a cell, rows from 75S, columns from 180W."""
    import numpy as np
    w, h = WAFS_SIZE
    la, lo = np.arange(-FLOW_LAT + 0.25, FLOW_LAT, 0.5), np.arange(-179.75, 180, 0.5)
    row, col = wafs_pixels(la, lo)
    v = tile.reshape(-1, h, w)[np.ix_(levels, row, col)].astype("float32")
    v = np.maximum(v - CALM * 100, 0).sum(0)
    return v.reshape(2 * FLOW_LAT, 2, 360, 2).mean((1, 3))


def flow(a, b):
    """The way from map a to the next, b (flow_sum of each): (rows, columns, 2) in degrees east and north, a node every
    FLOW_NODE degrees, the first half a node from the south-west corner."""
    import numpy as np
    q, r, up = FLOW_NODE, 7, 3
    nh, nw = a.shape[0] // q, a.shape[1] // q
    box = lambda f: np.pad(f, ((r + up, r + up), (0, 0)))
    pa, pb, out, mass = box(a), box(b), np.zeros((nh, nw, 2)), np.zeros((nh, nw))
    cols = (np.arange(nw)[:, None] * q + q // 2 + np.arange(-r, r + 1)) % a.shape[1]
    for j in range(nh):
        cy = j * q + q // 2
        k = max(0.2, math.cos(math.radians(cy - FLOW_LAT)))
        far, ys = min(8, round(4 / k)), np.arange(cy - r, cy + r + 1) + r + up
        A = pa[ys][:, cols]                                        # (window rows, nodes, window columns)
        e = (A ** 2).sum((0, 2)) + (pb[ys][:, cols] ** 2).sum((0, 2))
        cost = np.empty((2 * up + 3, 2 * far + 3, nw)); cost[:] = np.inf
        for dy in range(-up, up + 1):
            for dx in range(-far, far + 1):
                B = pb[ys + dy][:, (cols + dx) % a.shape[1]]
                cost[dy + up + 1, dx + far + 1] = ((A - B) ** 2).sum((0, 2)) + e * 0.004 * (dx * dx * k * k + dy * dy)
        for i in np.flatnonzero(e >= 1):
            c = cost[:, :, i]
            y, x = np.unravel_index(np.argmin(c), c.shape)
            if c[up + 1, far + 1] <= c[y, x]:
                y, x = up + 1, far + 1

            def part(l, m):                  # between the whole degrees, from the cost either side
                d = l + m - 2 * c[y, x]
                return float(np.clip((l - m) / (2 * d), -0.5, 0.5)) if 0 < d < np.inf else 0.0
            out[j, i] = (x - far - 1 + part(c[y, x - 1], c[y, x + 1])) * e[i], (y - up - 1 + part(c[y - 1, x], c[y + 1, x])) * e[i]
            mass[j, i] = e[i]

    def even(f):
        for _ in range(2):
            for ax in (0, 1):
                g = np.pad(f, ((1, 1), (0, 0)), mode="edge") if ax == 0 else np.pad(f, ((0, 0), (1, 1)), mode="wrap")
                f = (g[:-2] + 2 * g[1:-1] + g[2:]) / 4 if ax == 0 else (g[:, :-2] + 2 * g[:, 1:-1] + g[:, 2:]) / 4
        return f
    m = even(mass)
    return np.stack([np.where(m > 0, even(out[..., c]) / np.where(m > 0, m, 1), 0) for c in (0, 1)], -1)


def flow_text(f):
    """flow as text for index.json: base64 of a byte each, 128 + 16 a degree, east then north for each node."""
    import base64
    import numpy as np
    return base64.b64encode(np.clip(np.rint(f * 16 + 128), 0, 255).astype("uint8").tobytes()).decode()


def add_flow(times, out_dir, levels, old=()):
    """Give each entry of times (3 h apart, in order) its flow to the next; one whose two files are the published ones
    keeps the published flow."""
    import gzip
    pub = {(a["file"], b["file"]): a["flow"] for a, b in zip(old, old[1:]) if a.get("flow")}
    size, sums = WAFS_SIZE[0] * WAFS_SIZE[1] * (max(levels) + 1), {}

    def total(name):
        if name not in sums:
            with open(os.path.join(out_dir, name), "rb") as f:
                sums[name] = flow_sum(decode_runs(gzip.decompress(f.read()), size)[:size], levels)
        return sums[name]
    for a, b in zip(times, times[1:]):
        a.pop("flow", None)
        if parse_utc(b["utc"]) - parse_utc(a["utc"]) == timedelta(hours=3):
            a["flow"] = pub.get((a["file"], b["file"])) or flow_text(flow(total(a["file"]), total(b["file"])))
    if times:
        times[-1].pop("flow", None)


# ---------- half way between two maps
# Rough air grows and dies between maps three hours apart, which moving it along (flow) can't show. NOAA's GFS has the wind
# for every hour, so a model learned from the maps themselves (tools/learn_middle.py) works out one more map half way: in recent
# runs a map is held back and learned from the two either side and GFS. It learns on gaps of 3 h either side, twice the site's
# own, because NOAA has no maps in between to learn from; one learned on 6 h did nearly as well at 3 h, so that carries over.
MIDDLE_LEVELS = (240, 270, 300, 320, 340, 363, 390, 414, 450)       # lower down the page's own rule stands, worked out here
MIDDLE_INPUTS = ("rule", "less", "rule max 5", "rule mean 5", "rule mean 9", "rule and GFS", "before max", "after max", "below", "above", "est mean 3", "est mean 7",
                 "est change", "est change mean 7", "latitude", "level", *("p " + n for n in BETWEEN_PARTS))
MORE = 0.6                                       # MORE in site/app.js


def flow_pixels(f):
    """flow(...) in map pixels to the east and down for every pixel, read between its nodes as the page does (flowRead)."""
    import numpy as np
    la, lo = wafs_lats(), -WAFS_LON + (np.arange(WAFS_SIZE[0]) + 0.5) / WAFS_SIZE[0] * 2 * WAFS_LON
    y, x = np.clip((la + FLOW_LAT) / FLOW_NODE - 0.5, 0, f.shape[0] - 1.001), ((lo + 180) / FLOW_NODE - 0.5) % f.shape[1]
    y0, x0 = y.astype(int), x.astype(int)
    b, a, x1 = (y - y0)[:, None, None], (x - x0)[None, :, None], (x0 + 1) % f.shape[1]
    m = (f[y0][:, x0] * (1 - a) + f[y0][:, x1] * a) * (1 - b) + (f[y0 + 1][:, x0] * (1 - a) + f[y0 + 1][:, x1] * a) * b
    top = math.log(math.tan(math.pi / 4 + math.radians(WAFS_LAT) / 2))
    down = WAFS_SIZE[1] / (2 * top) * math.radians(1) / np.cos(np.radians(la))      # pixels a degree of latitude
    return (m[..., 0] * WAFS_SIZE[0] / (2 * WAFS_LON)).astype("float32"), (-m[..., 1] * down[:, None]).astype("float32")


def read_at(a, x, y):
    """The map a between its pixels, round the world."""
    import numpy as np
    h, w = a.shape
    y = np.clip(y, 0, h - 1.001)
    x0, y0 = np.floor(x).astype("int32"), y.astype("int32")
    p, q, x1, x0 = (x - x0).astype("float32"), (y - y0).astype("float32"), (x0 + 1) % w, x0 % w
    return (a[y0, x0] * (1 - p) + a[y0, x1] * p) * (1 - q) + (a[y0 + 1, x0] * (1 - p) + a[y0 + 1, x1] * p) * q


def half_way(a, b, way):
    """Two maps (calm filled in) each moved half the way to the other (flow_pixels, or None where nothing moves)."""
    import numpy as np
    if way is None:
        return a, b
    y, x = np.meshgrid(np.arange(a.shape[0], dtype="float32"), np.arange(a.shape[1], dtype="float32"), indexing="ij")
    return read_at(a, x - way[0] / 2, y - way[1] / 2), read_at(b, x + way[0] / 2, y + way[1] / 2)


def middle_rule(x, y):
    """betweenMaps in site/app.js, half way."""
    import numpy as np
    return ((x + y) / 2 + MORE / 4 * np.abs(x - y)).astype("float32")


def middle_inputs(before, after, way, est, parts, fl):
    """What the model sees for level fl, [pixels, MIDDLE_INPUTS]. before, after: {level: EDR, 0 calm}; est: the estimate at the first
    map's time, half way and at the second's, fitted to the maps, each {level: 600x900}; parts: {level: BETWEEN_PARTS half way}."""
    import numpy as np
    full = lambda v: np.where(v > 0, v, CALM).astype("float32")
    lev = sorted(WAFS_LEVELS)
    x, y = half_way(full(before[fl]), full(after[fl]), way)
    rule = middle_rule(x, y)
    near = lambda k: middle_rule(*half_way(full(before[k]), full(after[k]), way))
    now = spread(est[1][fl], 3)
    change = now - sum(half_way(spread(est[0][fl], 3), spread(est[2][fl], 3), way)) / 2
    shape = rule.shape
    rows = [rule, np.minimum(x, y), spread(rule, 5, True), spread(rule, 5), spread(rule, 9), rule + change / 2, spread(x, 3, True), spread(y, 3, True),
            near(max(k for k in lev if k < fl)), near(min((k for k in lev if k > fl), default=fl)), now, spread(est[1][fl], 7), change, spread(change, 7),
            np.repeat(np.abs(wafs_lats())[:, None], shape[1], 1), np.full(shape, fl), *parts[fl]]
    return np.stack([r.ravel() for r in rows], 1).astype("float32")


def middle_level(model, X):
    """A level half way as the maps would show it. model: (booster, cuts)."""
    import numpy as np
    out = np.zeros(len(X), "float32")
    some = (X[:, MIDDLE_INPUTS.index("rule max 5")] > CALM + 0.003) | (X[:, MIDDLE_INPUTS.index("est mean 3")] > CALM)   # nothing near and none in GFS: blank
    if some.any():
        out[some] = between_values(model[0].predict(X[some], num_threads=1), model[1])
    return out


def fit_middle(est, before, after):
    """est (as in middle_inputs) rescaled to the official maps either side."""
    import numpy as np
    lev = [fl for fl in MIDDLE_LEVELS if fl in WAFS_LEVELS and fl in est[0]]
    pick = lambda *maps: np.stack([m[fl][::3, ::3] for m in maps for fl in lev]).astype("float32").ravel()
    fit = fit_to_official(pick(est[0], est[2]), pick(before, after))
    return [{fl: rescale_values(e.astype("float32"), fit).astype("float32") for fl, e in x.items()} for x in est]


def middle_model(site):
    """The published model of tools/learn_middle.py as (text, cuts), or None: then the page fills the three hours itself."""
    import gzip
    try:
        import lightgbm  # noqa: F401
        get = lambda name: http_get(f"{site.rstrip('/')}/data/middle/{name}", timeout=60, tries=2)
        ix = json.loads(get("index.json"))
        return (gzip.decompress(get("model.txt.gz")).decode(), ix["cuts"]) if ix["inputs"] == list(MIDDLE_INPUTS) else None
    except Exception as e:
        log(f"  no model for the hours between the maps: {e}")
        return None


def make_middle(job, kept=None):
    """One map half way between two published files, written as levels only (no storm cover, no comparison, no weather). Runs in a process
    of its own. The estimate comes from the later map's GFS run: at both maps' hours, and the mean of the two hours in between. kept: the estimates at the maps' own hours,
    which the next pair needs again."""
    import gzip
    import numpy as np
    out_dir, a, b, name, levels, run, fhr, model = job
    import lightgbm
    shape = (len(levels), WAFS_SIZE[1], WAFS_SIZE[0])

    def tile(f):
        with open(os.path.join(out_dir, f), "rb") as fh:
            return decode_runs(gzip.decompress(fh.read()), int(np.prod(shape)))[:int(np.prod(shape))].reshape(shape)
    try:
        ta, tb = tile(a), tile(b)
        kept, want = {} if kept is None else kept, {fl: LEVEL_HPA[fl] for fl in MIDDLE_LEVELS}
        for k in [k for k in kept if k not in ((run, fhr - 3), (run, fhr))]:
            del kept[k]
        for h in (fhr - 3, fhr):
            if (run, h) not in kept:
                kept[run, h] = fetch_between(run, h, want, parts=False)[0]
        x, y = fetch_between(run, fhr - 2, want), fetch_between(run, fhr - 1, want)
        before, after = ({fl: t[k].astype("float32") / 100 for k, fl in enumerate(levels)} for t in (ta, tb))
        est = fit_middle([kept[run, fhr - 3], {fl: (x[0][fl] + y[0][fl]) / 2 for fl in MIDDLE_LEVELS}, kept[run, fhr]], before, after)
        parts = {fl: (x[1][fl] + y[1][fl]) / 2 for fl in MIDDLE_LEVELS}
        del x, y
        off = [k for k, fl in enumerate(levels) if fl in WAFS_LEVELS]
        way = flow_pixels(np.rint(flow(flow_sum(ta, off), flow_sum(tb, off)) * 16) / 16)
        model, out = (lightgbm.Booster(model_str=model[0]), model[1]), np.zeros(shape, "float32")
        for k, fl in enumerate(levels):
            if fl in MIDDLE_LEVELS:
                out[k] = middle_level(model, middle_inputs(before, after, way, est, parts, fl)).reshape(shape[1:])
            else:                                # as the page does it; near the ground nothing moves (flowShare)
                full = lambda v: np.where(v > 0, v, CALM).astype("float32")
                v = middle_rule(*half_way(full(before[fl]), full(after[fl]), way if fl >= 140 else None))
                out[k] = np.where((v >= WAFS_MIN - 1e-6) if fl >= 140 else (before[fl] > 0) | (after[fl] > 0), v, 0)
        with open(os.path.join(out_dir, name), "wb") as f:
            f.write(gzip.compress(encode_runs(np.clip(np.rint(out * 100), 0, 200).astype("uint8")), 9, mtime=0))
        return name
    except Exception as e:                       # the page fills these three hours as it did before
        print(f"  no map half way before {b}: {type(e).__name__} {e}", flush=True)
        return None


def make_middles(jobs):
    kept = {}
    return [make_middle(j, kept) for j in jobs]


MIDDLE_WAIT = 900       # seconds the maps half way may take


def middles_wait():
    """Whether this refresh leaves the slow work of the maps half way to the one after it (WTD_EXTRA in forecast.yml)."""
    return os.environ.get("WTD_EXTRA") == "0"


def free_memory():
    """GB a new process could take."""
    try:
        with open("/proc/meminfo") as f:
            return next(int(x.split()[1]) for x in f if x.startswith("MemAvailable")) / 1e6
    except (OSError, StopIteration):
        return 99.0


def add_middles(times, out_dir, levels, model, site=None, old=(), workers=None):
    """Give each entry of times (3 h apart, in order) the file of the map half way to the next ("mid"). One made from the same two maps
    is taken over from the site."""
    import gzip
    import multiprocessing
    from concurrent.futures import ProcessPoolExecutor
    stem = lambda f: re.sub(r"[sc]+(?=[a-z]*\.gz$)|\.gz$", "", f)        # the storm image and the comparison don't matter here
    pub, jobs = {x["mid"] for x in old if x.get("mid")}, []
    for a, b in zip(times, times[1:]):
        a.pop("mid", None)
        t, run = parse_utc(b["utc"]), parse_run(b["run"])
        if t - parse_utc(a["utc"]) != timedelta(hours=3):
            continue
        name = f"{stem(a['file'])}-{stem(b['file'])}h.gz"
        if name in pub and site_file(site, "wafs", name, out_dir, lambda body: bool(gzip.decompress(body))):
            a["mid"] = name
        elif model:
            jobs.append((a, (out_dir, a["file"], b["file"], name, list(levels), run, int((t - run).total_seconds() // 3600), model)))
    if jobs:
        n = min(len(jobs), workers or max(1, min(4, os.cpu_count() or 1, int(free_memory() / 3.3))))        # each takes up to 3 GB
        part = [jobs[len(jobs) * k // n:len(jobs) * (k + 1) // n] for k in range(n)]       # neighbours together: they share an estimate
        # new processes, not copies of this one: LightGBM has used threads here (learned_level), and a copy then waits for them for ever
        ex = ProcessPoolExecutor(n, mp_context=multiprocessing.get_context("spawn"))
        try:
            end = time.time() + MIDDLE_WAIT
            for some, f in [(p, ex.submit(make_middles, [j for _, j in p])) for p in part]:
                for (a, _), name in zip(some, f.result(max(end - time.time(), 0.1))):
                    if name:
                        a["mid"] = name
        except Exception as e:                   # never hold up NOAA's own maps
            log(f"  maps half way given up: {type(e).__name__} {e}")
            for p in list((ex._processes or {}).values()):
                p.kill()
        ex.shutdown(wait=False, cancel_futures=True)
    if times:
        times[-1].pop("mid", None)
    log(f"  {sum('mid' in t for t in times)} maps half way between two, {len(jobs)} of them worked out now")


def parse_utc(text):
    return datetime.strptime(text, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)


def mirror(out_dir, hours=51, now=None, low=True, site=None):
    """Copy the official forecast for the next two days into out_dir, in a form a web
    page on the same site can read: one file per valid time plus index.json. With low,
    what GFS adds goes in too: WTD's estimate below the official maps (fetch_low), when GFS answers, and the
    levels between the maps' own (BETWEEN; plain lines for a time GFS can't give).
    With site (the published site's address), times NOAA has nothing newer for are taken from
    there, so a refresh takes seconds when nothing is new, and a time never goes back to an older run."""
    import gzip
    from concurrent.futures import ThreadPoolExecutor
    now = now or datetime.now(timezone.utc)
    t = now.replace(minute=0, second=0, microsecond=0)
    t -= timedelta(hours=t.hour % 3 + 3)
    os.makedirs(out_dir, exist_ok=True)
    valid = []
    while t <= now + timedelta(hours=hours):
        valid.append(t)
        t += timedelta(hours=3)
    iso = lambda t: t.strftime("%Y-%m-%dT%H:%M:%SZ")
    ix = site_index(site, "wafs")            # the published copy, if its files have the same layout as ours will
    old = {x["utc"]: x for x in ix["times"]} if ix and bool(ix.get("low_run")) == low else {}
    copy = lambda o: o if o and site_file(site, "wafs", o["file"], out_dir, lambda body: bool(gzip.decompress(body))) else None
    model = between_model(site) if low and site else None
    bumps = bump_model(site) if low and site else None
    mend = lambda o: not o.get("between") or model and o["between"] != "learned" or bool(bumps) != bool(o.get("bumps"))    # its levels can be better now
    with ThreadPoolExecutor(6) as ex:
        better = dict(zip(valid, ex.map(lambda t: improves(t, now, old.get(iso(t))) or low and iso(t) in old and mend(old[iso(t)]), valid)))
        kept = dict(zip(valid, ex.map(lambda t: None if better[t] else copy(old.get(iso(t))), valid)))
    fresh = [t for t in valid if better[t] or not kept[t] and iso(t) in old]   # better at NOAA, or lost on the way from the site
    lows, low_run = fetch_low(fresh, now) if low and fresh else ({}, None)
    if old and not fresh:
        low_run = parse_run(ix["low_run"]) if low else None
    elif old and low and not lows:           # no GFS today: everything again, without the levels below FL140
        for o in kept.values():
            if o:
                os.remove(os.path.join(out_dir, o["file"]))
        old, kept, fresh = {}, {}, [t for t in valid if better[t] or kept.get(t)]
    has_low = bool(lows) or bool(old and low)

    def one(t):
        o = old.get(iso(t))
        got = fetch_wafs_images(t, now, parse_run(o["run"]) if o else None)
        if got is None or o and o["storms"] and got[1] is None and got[2] == parse_run(o["run"]):
            return copy(o)                   # NOAA didn't answer, or gave less than the site has
        edr, cb, run = got
        pr, pf = run - timedelta(hours=6), int((t - run).total_seconds() // 3600) + 6
        prev = fetch_wafs_levels(pr, pf) if pf in WAFS_HOURS else None   # the run before, for how sure it is
        est = parts = None
        for back in (0, 6) if low else ():   # the maps' own GFS run, else the one before
            try:
                raw, parts = fetch_between(run - timedelta(hours=back), int((t - run).total_seconds() // 3600) + back, LEVEL_HPA if bumps else None)
                est = fit_between(raw, edr)
                break
            except Exception as e:
                log(f"  between the maps' levels for {t:%d %b %H:%MZ}: {e}")
        if low:
            shaken = bool(est and bumps)
            new = lambda e, step: {**add_between(e, est, parts, model), **(bump_levels(e, raw, parts, bumps, step) if shaken else {})}
            edr, prev = new(edr, 1), prev and new(prev, 2)
        name = save_mirror_tile(out_dir, t, run, edr, cb, prev, lows.get(t), ("f" if shaken else "b" if est and model else "m" if est else "l") if low else "")
        log(f"  {t:%d %b %H:%MZ} from the {run:%d %b %HZ} run" + (f", compared with the {pr:%HZ} run" if prev is not None else ""))
        return {"utc": iso(t), "file": name, "run": run.strftime("%Y-%m-%dT%HZ"),
                "storms": cb is not None, "prev_run": pr.strftime("%Y-%m-%dT%HZ") if prev is not None else None, "between": ("learned" if model else "rule") if est else False, "bumps": bool(low and shaken)}
    with ThreadPoolExecutor(2) as ex:        # two times at once, four images each
        kept.update(zip(fresh, ex.map(one, fresh)))
    times = [kept[t] for t in valid if kept.get(t)]
    log(f"  {len(times)} times, {len(fresh)} of them looked up at NOAA, the rest as already published")
    if not times:
        raise SystemExit("NOAA's WAFS maps had nothing for the next two days.")
    LV = (list(LOW_LEVELS) if has_low else []) + sorted([*WAFS_LEVELS, *(BETWEEN if low else ())])
    add_flow(times, out_dir, [k for k, fl in enumerate(LV) if fl in WAFS_LEVELS], ix["times"] if old else ())
    if low and site:
        add_middles(times, out_dir, LV, None if middles_wait() else middle_model(site), site, ix["times"] if old else ())
    index = {
        "version": 2, "code": code_id(), "generated_utc": now.strftime("%Y-%m-%dT%H:%M:%SZ"), "times": times, "coding": "runs",
        "format": "gzip of encode_runs: the 900x600 levels stacked top to bottom, then the storm cover, then the "
                  "previous run's category where it differs (mirror_tile), as runs of equal non-zero values",
        "mid_planes": len(LV),               # in the files half way between two maps ("mid"): the levels only
        "planes": 2 * len(LV) + 1 + ((len(WX_LEVELS) + 1) if has_low else 0), "prev_planes": len(LV) + 1,
        "levels_fl": LV, "size": list(WAFS_SIZE), "lat": WAFS_LAT, "lon": WAFS_LON,
        "flow_node": FLOW_NODE, "flow_lat": FLOW_LAT, "min_edr": WAFS_MIN, "no_data": MIRROR_NO_DATA, "thresholds": DEFAULT_THRESHOLDS,
        "note": "Turbulence: the official WAFS forecast from NOAA and the UK Met Office (Turbli uses NOAA's GTG, "
                f"which goes into it), read from NOAA's public maps. Those maps show EDR from {WAFS_MIN:.2f} up in steps of 0.02, "
                "at 8 flight levels, for about two days ahead; anything lighter counts as smooth. Storm strip: "
                "storm-cloud cover from the same official maps.",
    }
    if low:
        index["note"] += " Between those levels, from 30,000 ft, NOAA's GFS wind forecast says how the turbulence changes with height."
    if any(x.get("mid") for x in times):
        index["note"] += " Half way between two maps WTD works out one more, from NOAA's hourly GFS winds."
    if any(x.get("bumps") for x in times):
        index["note"] += " From 24,000 ft up WTD moves the rough air to where flights were really shaken in air like it (flight data: adsb.lol, ODbL)."
    if has_low:
        index["note"] += (" Below 14,000 ft there is no official forecast: WTD's own estimate from NOAA's GFS (wind near the "
                          "ground, rising air on sunny days, wind shear, mountain waves, showers), with cloud, icing and rain.")
        index.update({"est_below_fl": min(WAFS_LEVELS), "low_run": low_run.strftime("%Y-%m-%dT%HZ"), "wx_planes": 2 * len(LV) + 1,
                      "wx_levels_fl": list(WX_LEVELS),
                      "wx_note": "Below FL140, WTD's estimate from NOAA's GFS (low_fields). wx planes, one per wx_levels_fl: "
                                 "1 in cloud, 2 in cloud with icing; then the ground: 0 dry, 1 rain, "
                                 "2 heavy rain, 3 snow, 4 freezing rain or ice pellets, 5 thunderstorms."})
    with open(os.path.join(out_dir, "index.json"), "w") as f:
        json.dump(index, f, separators=(",", ":"))
    log(f"Mirrored {len(times)} forecast times, {times[0]['utc']} to {times[-1]['utc']}, into {out_dir}")
    return index


WIND_MIRROR_HPA = {300: 300, 340: 250, 390: 200}   # flight level -> GFS pressure level


def pressure_fl(pa):
    """Flight level (hundreds of feet in the standard atmosphere) of a pressure in Pa."""
    import numpy as np
    hpa = np.asarray(pa, dtype="float64") / 100.0
    with np.errstate(invalid="ignore", divide="ignore"):
        low = 145366.45 * (1 - (hpa / 1013.25) ** 0.190284)                 # below 11 km
        high = (11000 + 6341.62 * np.log(226.32 / hpa)) * 3.28084           # above it
    return np.where(hpa >= 226.32, low, high) / 100.0


def wind_tile(fields):
    """Winds as one RGB image, 1 degree per pixel, north at the top, 0E at the left: the
    levels of WIND_MIRROR_HPA stacked top to bottom. Red = eastward wind in knots / 2 + 128,
    green = northward wind likewise. fields is {hPa: (u, v)} in m/s on the 0.25 degree grid.
    If fields has "sky" = (tropopause height in standard-atmosphere metres, convective
    cloud top pressure in Pa with NaN where there is none), a fourth block follows:
    red = tropopause flight level / 3, green = storm-cloud top flight level / 3 (0 = none).
    If it has "air" = ({hPa: temperature in K}, {hPa: cloud cover %}, cover % of the low and middle
    cloud, below about FL270) as well, a block per level follows: red = temperature in C + 100,
    green = cloud cover there, blue = the cover below (first of these blocks only); 2 C and 20% steps,
    which pack smaller."""
    import numpy as np
    rows = []
    for hpa in WIND_MIRROR_HPA.values():
        u, v = (np.asarray(x)[::4, ::4] * 1.943844 for x in fields[hpa])
        enc = lambda x: np.clip(np.rint(x / 2 + 128), 0, 255)
        rows.append(np.stack([enc(u), enc(v), np.zeros_like(u)], axis=-1))
    if "sky" in fields:
        trop, top = (np.asarray(x, dtype="float64") for x in fields["sky"])
        # a storm top is a peak: keep the highest in each 1 degree box, not one sample of it
        tfl = np.nan_to_num(pressure_fl(top), nan=0.0)
        pad = np.zeros((724, 1440)); pad[:721] = tfl
        peak = pad.reshape(181, 4, 360, 4).max(axis=(1, 3))
        t = np.clip(np.rint(trop[::4, ::4] * 3.28084 / 100 / 3), 0, 255)
        rows.append(np.stack([t, np.clip(np.rint(peak / 3), 0, 255), np.zeros_like(t)], axis=-1))
        if "air" in fields:
            temp, cloud, under = fields["air"]
            step = lambda x: np.clip(np.rint(np.nan_to_num(np.asarray(x)[::4, ::4]) / 20) * 20, 0, 100)
            for i, hpa in enumerate(WIND_MIRROR_HPA.values()):
                rows.append(np.stack([np.clip(np.rint((np.asarray(temp[hpa])[::4, ::4] - 273.15) / 2) * 2 + 100, 0, 255), step(cloud[hpa]), step(under) * (i == 0)], axis=-1))
    return np.concatenate(rows).astype("uint8")


def fetch_gfs_winds(url, workdir):
    """{hPa: (u, v)} for the mirror's levels from one GFS file, whole globe, m/s, with "sky" and "air" as wind_tile takes them."""
    import eccodes
    import numpy as np
    want = {f"{h} mb": h for h in WIND_MIRROR_HPA.values()}
    recs = [r for r in parse_idx(http_get(url + ".idx", timeout=60).decode("utf-8", "replace"))
            if (r.var in ("UGRD", "VGRD", "TMP", "TCDC") and r.level in want)
            or ((r.var, r.level) in (("LCDC", "low cloud layer"), ("MCDC", "middle cloud layer")) and "ave" not in r.desc)
            or (r.var, r.level) in (("ICAHT", "tropopause"), ("PRES", "convective cloud top level"))]
    if sum(r.var in ("UGRD", "VGRD") for r in recs) != 2 * len(want):
        raise WafsMapError(f"{len(recs)} wind records in {url}")
    path, out, sky, under = os.path.join(workdir, "wind.sub"), {}, {}, []
    with open(path, "wb") as f:
        for se in merged_ranges(recs):
            f.write(http_get(url, rng=se, timeout=180))
    with open(path, "rb") as f:
        while True:
            gid = eccodes.codes_grib_new_from_file(f)
            if gid is None:
                break
            try:
                name, hpa = eccodes.codes_get(gid, "shortName"), int(eccodes.codes_get(gid, "level"))
                kind = str(eccodes.codes_get(gid, "typeOfLevel"))
                ni, nj = int(eccodes.codes_get(gid, "Ni")), int(eccodes.codes_get(gid, "Nj"))
                vals = np.asarray(eccodes.codes_get_values(gid), dtype="float64")
                if int(eccodes.codes_get(gid, "bitmapPresent")):
                    vals[vals == float(eccodes.codes_get(gid, "missingValue"))] = np.nan
                grid = vals.reshape(nj, ni)
                if float(eccodes.codes_get(gid, "latitudeOfFirstGridPointInDegrees")) < 0:
                    grid = grid[::-1]
                if kind == "tropopause":
                    sky["trop"] = grid
                elif kind.startswith("convectiveCloud"):
                    sky["top"] = grid
                elif kind != "isobaricInhPa":
                    under.append(grid)
                else:
                    out.setdefault(hpa, {})[name] = grid
            finally:
                eccodes.codes_release(gid)
    os.remove(path)
    fields = {h: (d["u"], d["v"]) for h, d in out.items()}
    cover = lambda d: next((v for k, v in d.items() if k not in ("u", "v", "t")), None)   # the cloud cover: eccodes names it tcc, cc or ccl by version
    if len(under) == 2 and all("t" in d and cover(d) is not None for d in out.values()):
        fields["air"] = ({h: d["t"] for h, d in out.items()}, {h: cover(d) for h, d in out.items()}, np.fmax(*under))
    if "trop" in sky and "top" in sky:
        fields["sky"] = (sky["trop"], sky["top"])
    return fields


def mirror_winds(out_dir, hours=51, now=None, site=None):
    """Winds near cruise level for the next two days, from NOAA's GFS forecast, as one
    small image per 3-hourly time plus index.json, for the page's wind arrows and
    head- and tailwind. With site, times the published copy has from the same GFS run are taken from there."""
    import tempfile
    from concurrent.futures import ThreadPoolExecutor
    from PIL import Image
    now = now or datetime.now(timezone.utc)
    t0 = now.replace(minute=0, second=0, microsecond=0)
    t0 -= timedelta(hours=t0.hour % 3 + 3)
    valid = [t0 + timedelta(hours=3 * k) for k in range(int((hours + 6) // 3) + 1)]
    c = now.replace(minute=0, second=0, microsecond=0)
    c -= timedelta(hours=c.hour % 6)
    cycle = base = None
    for k in range(1, 6):                 # the newest run that already has its last needed hour
        cyc = c - timedelta(hours=6 * k)
        hh, fhr = cyc.strftime("%H"), int((valid[-1] - cyc).total_seconds() // 3600)
        b = GFS_MIRRORS[0].format(ymd=cyc.strftime("%Y%m%d"), hh=hh)
        try:
            http_get(b + GFS_FILES[0].format(hh=hh, fhr=fhr) + ".idx", timeout=30, tries=2)
        except Exception:
            continue
        cycle, base = cyc, b
        break
    if cycle is None:
        raise SystemExit("Couldn't find a complete GFS run for the winds.")
    os.makedirs(out_dir, exist_ok=True)
    ix = site_index(site, "wind")
    old = {x["utc"]: x for x in ix["times"]} if ix else {}
    same = bool(ix) and ix.get("run") == cycle.strftime("%Y-%m-%dT%HZ")
    copy = lambda o: o if o and site_file(site, "wind", o["file"], out_dir, lambda body: body[:4] == b"\x89PNG") else None
    with tempfile.TemporaryDirectory() as work:
        def one(t):
            fhr, utc = int((t - cycle).total_seconds() // 3600), t.strftime("%Y-%m-%dT%H:%M:%SZ")
            if fhr < 0:
                return copy(old.get(utc))
            if same and copy(old.get(utc)):
                return old[utc]
            sub = os.path.join(work, t.strftime("%d%H"))
            os.makedirs(sub, exist_ok=True)
            try:
                fields = fetch_gfs_winds(base + GFS_FILES[0].format(hh=cycle.strftime("%H"), fhr=fhr), sub)
            except Exception as e:
                log(f"  winds for {t:%d %b %H:%MZ} didn't load: {e}")
                return copy(old.get(utc))    # the run before's, if the site has it
            name = t.strftime("%Y%m%d%H") + ".png"
            Image.fromarray(wind_tile(fields), "RGB").save(os.path.join(out_dir, name), optimize=True)
            return {"utc": utc, "file": name, "sky": "sky" in fields, "air": "sky" in fields and "air" in fields}
        with ThreadPoolExecutor(3) as ex:
            times = [x for x in ex.map(one, valid) if x]
    if not times:
        raise SystemExit("No GFS winds could be read.")
    with open(os.path.join(out_dir, "index.json"), "w") as f:
        json.dump({"version": 1, "code": code_id(), "run": cycle.strftime("%Y-%m-%dT%HZ"), "times": times, "levels_fl": list(WIND_MIRROR_HPA),
                   "levels_hpa": list(WIND_MIRROR_HPA.values()), "size": [360, 181], "knots_per_step": 2, "zero": 128, "sky_fl_per_step": 3,
                   "note": "Winds from NOAA's GFS forecast."}, f, separators=(",", ":"))
    log(f"Mirrored winds for {len(times)} times from the {cycle:%d %b %HZ} GFS run into {out_dir}")


# ------------------------------------------------------------- below the official maps
# The official maps start at FL140. Below it there is no public forecast for the whole
# world, so these levels are WTD's estimate from NOAA's GFS (0.5 degree file, the same
# run for every time), worked out from the physics of the lowest few kilometres:
#  - near the ground, wind over rough ground (friction velocity u*): eps = u*^3 / (k z),
#    fading to nothing at the top of the mixed layer (GFS's HPBL);
#  - on sunny days, rising air (convective velocity w* from the surface heat flux):
#    eps = 0.5 w*^3 / zi through the mixed layer;
#  - above it, wind shear between GFS's levels, damped by stability (Richardson number);
#  - mountain waves (the upper levels' mwt_edr) and showers or storms (convective rain
#    with CAPE).
# EDR = eps^(1/3). Typical results: a sunny afternoon over land about 0.15 (light), a
# gale near the ground 0.2-0.3 (moderate), calm nights 0. The page draws these levels as
# "less sure".
LOW_LEVELS_FT = (1000, 3000, 6000, 10000)        # altitude (feet above sea level, as below transition)
LOW_LEVELS = tuple(f // 100 for f in LOW_LEVELS_FT)
WX_LEVELS = LOW_LEVELS + (140,)                   # cloud and icing also at the lowest official level
GFS_LOW_HPA = (1000, 950, 900, 850, 800, 700, 600, 500)
GFS_LOW_FILE = "gfs.t{hh}z.pgrb2.0p50.f{fhr:03d}"
GFS_LOW_SFC = {("HGT", "surface"), ("FRICV", "surface"), ("SHTFL", "surface"), ("HPBL", "surface"), ("CAPE", "surface"),
               ("PRATE", "surface"), ("CPRAT", "surface"), ("CRAIN", "surface"), ("CSNOW", "surface"),
               ("CFRZR", "surface"), ("CICEP", "surface")}
LOW_MIX_L = 40.0        # mixing length (m) for shear turbulence above the mixed layer
LOW_RI_CRIT = 1.0       # shear turbulence fades out by this Richardson number (GFS layers are thick)
LOW_EDR_MIN = 0.12      # lighter is stored as calm (keeps the files small; the page counts calm as 0.12)
GRIB_LOCK = __import__("threading").Lock()


def fetch_gfs_low(url, workdir):
    """The fields for the low levels from one 0.5 degree GFS file: {(shortName, level): grid},
    pressure levels keyed by hPa, surface ones by "sfc". Rows from 90N, columns from 0E."""
    import eccodes
    import numpy as np
    want = {f"{h} mb" for h in GFS_LOW_HPA}
    recs, seen = [], set()
    for r in parse_idx(http_get(url + ".idx", timeout=60).decode("utf-8", "replace")):
        k = (r.var, r.level)
        inst = "ave" not in r.desc and "acc" not in r.desc
        if r.var in ("UGRD", "VGRD", "TMP", "HGT", "TCDC") and r.level in want and inst:
            recs.append(r)
        elif k in GFS_LOW_SFC and k not in seen and (inst or r.var == "SHTFL"):
            seen.add(k); recs.append(r)
    if len(recs) < 5 * len(GFS_LOW_HPA) + len(GFS_LOW_SFC) - 1:
        raise WafsMapError(f"only {len(recs)} low-level records in {url}")
    path, out = os.path.join(workdir, "low.sub"), {}
    with open(path, "wb") as f:
        for se in merged_ranges(recs):
            f.write(http_get(url, rng=se, timeout=180))
    order = sorted(recs, key=lambda r: r.start)          # the messages come in the order of their bytes
    with GRIB_LOCK, open(path, "rb") as f:               # downloads overlap; decoding takes turns
        for r in order:
            gid = eccodes.codes_grib_new_from_file(f)
            if gid is None:
                raise WafsMapError(f"{url}: fewer messages than records")
            try:
                ni, nj = int(eccodes.codes_get(gid, "Ni")), int(eccodes.codes_get(gid, "Nj"))
                vals = np.asarray(eccodes.codes_get_values(gid), dtype="float64")
                if int(eccodes.codes_get(gid, "bitmapPresent")):
                    vals[vals == float(eccodes.codes_get(gid, "missingValue"))] = np.nan
                grid = vals.reshape(nj, ni)
                if float(eccodes.codes_get(gid, "latitudeOfFirstGridPointInDegrees")) < 0:
                    grid = grid[::-1]
                out[(r.var, int(r.level.split()[0]) if r.level.endswith(" mb") else "sfc")] = grid
            finally:
                eccodes.codes_release(gid)
    os.remove(path)
    return out


def low_fields(F):
    """EDR at LOW_LEVELS, cloud and icing at WX_LEVELS and the weather at the ground, from
    fetch_gfs_low's fields. Returns (edr {FL: grid}, wx {FL: grid}, ground grid), all on
    the GFS grid. wx: 1 in cloud (three quarters cover or more), 2 in cloud at 0 to -20 C
    (icing), else 0. ground: 0 dry, 1 rain,
    2 heavy rain (4 mm/h or more), 3 snow, 4 freezing rain or ice pellets, 5 thunderstorms."""
    import numpy as np
    P = [p for p in GFS_LOW_HPA if ("HGT", p) in F]
    H = np.stack([F[("HGT", p)] for p in P])                       # height of each level, m
    U = np.stack([F[("UGRD", p)] for p in P]); V = np.stack([F[("VGRD", p)] for p in P])
    T = np.stack([F[("TMP", p)] for p in P])
    C = np.stack([np.nan_to_num(F.get(("TCDC", p), np.zeros_like(H[0]))) for p in P])
    TH = T * (1000.0 / np.array(P, float)[:, None, None]) ** 0.2857  # potential temperature
    sfc = lambda k: np.nan_to_num(F.get((k, "sfc"), np.zeros_like(H[0])))
    orog, ustar, hflux, zi = sfc("HGT"), np.maximum(sfc("FRICV"), 0), sfc("SHTFL"), np.maximum(sfc("HPBL"), 50)
    cape, prate, cprat = sfc("CAPE"), sfc("PRATE") * 3600, sfc("CPRAT") * 3600   # mm/h
    # mountain waves, as aloft: terrain roughness under the 700 hPa wind
    from numpy.lib.stride_tricks import sliding_window_view
    rough = sliding_window_view(np.pad(orog, ((1, 1), (1, 1)), mode="edge"), (3, 3)).std(axis=(2, 3))
    j7 = P.index(700) if 700 in P else len(P) // 2
    mwt = mwt_edr(rough, np.hypot(U[j7], V[j7]))
    storm = (cprat >= 1.0) & (cape >= 300)
    conv = np.where(storm, np.minimum(0.45, 0.16 + 0.02 * cprat), 0.0)   # showers light, heavy ones moderate

    def at(z):
        """Values at height z (m above sea level): interpolated between GFS's levels."""
        k = np.clip((H <= z).sum(axis=0) - 1, 0, len(P) - 2)
        h0, h1 = np.take_along_axis(H, k[None], 0)[0], np.take_along_axis(H, k[None] + 1, 0)[0]
        w = np.clip((z - h0) / np.maximum(h1 - h0, 1), 0, 1)
        g = lambda A: (lambda a, b: a + (b - a) * w)(np.take_along_axis(A, k[None], 0)[0], np.take_along_axis(A, k[None] + 1, 0)[0])
        dz = np.maximum(h1 - h0, 1)
        d = lambda A: (np.take_along_axis(A, k[None] + 1, 0)[0] - np.take_along_axis(A, k[None], 0)[0]) / dz
        return g, d

    edr, wx = {}, {}
    for fl in WX_LEVELS:
        z = fl * 100 * 0.3048
        g, d = at(z)
        agl = z - orog
        above = agl > 0
        t = g(T)
        cloud = g(C)
        inc = cloud >= 75
        ice = inc & (t <= 273.15) & (t >= 253.15)
        wx[fl] = np.where(above, inc.astype("uint8") + ice, 0).astype("uint8")
        if fl not in LOW_LEVELS:
            continue
        S = np.hypot(d(U), d(V))                                      # wind shear, 1/s
        N2 = 9.81 / np.maximum(g(TH), 200) * d(TH)
        Ri = N2 / np.maximum(S * S, 1e-8)
        eps = LOW_MIX_L ** 2 * S ** 3 * np.clip(1 - Ri / LOW_RI_CRIT, 0, 1)
        za = np.maximum(agl, 30.0)
        inside = agl < zi
        eps = eps + np.where(inside, ustar ** 3 / (0.4 * za) * (1 - np.clip(agl / zi, 0, 1)), 0)
        wstar3 = 9.81 / np.maximum(t, 200) * np.maximum(hflux, 0) / (1.1 * 1005) * zi
        eps = eps + np.where(inside, 0.5 * wstar3 / zi, 0)
        e = np.maximum.reduce([np.cbrt(eps), mwt, conv])
        e = np.where(above & (e >= LOW_EDR_MIN), np.minimum(e, EDR_MAX), 0.0)
        edr[fl] = np.nan_to_num(e).astype("float32")
    rain = prate >= 0.1
    gnd = np.zeros(orog.shape, "uint8")
    gnd[rain & (sfc("CRAIN") > 0)] = 1
    gnd[rain & (sfc("CRAIN") > 0) & (prate >= 4)] = 2
    gnd[rain & (sfc("CSNOW") > 0)] = 3
    gnd[rain & ((sfc("CFRZR") > 0) | (sfc("CICEP") > 0))] = 4
    gnd[rain & (gnd == 0)] = 1
    gnd[storm] = 5
    return edr, wx, gnd


def gfs_on_wafs(grid, agg="max"):
    """A field on GFS's global grid (rows from 90N, columns from 0E) on the official maps'
    900x600 Web Mercator pixels: the largest (or nearest) value among the grid points in each pixel."""
    import numpy as np
    w, h = WAFS_SIZE
    nj, ni = grid.shape
    step = 360.0 / ni
    top = math.log(math.tan(math.pi / 4 + math.radians(WAFS_LAT) / 2))
    edges = top - np.arange(h + 1) / h * 2 * top
    lat_e = np.degrees(2 * np.arctan(np.exp(edges)) - np.pi / 2)
    lon_e = -WAFS_LON + np.arange(w + 1) / w * 2 * WAFS_LON
    out = np.zeros((h, w), grid.dtype)
    rows = [np.arange(int(np.floor((90 - lat_e[r]) / step + 0.5)), max(int(np.floor((90 - lat_e[r]) / step + 0.5)) + 1,
            int(np.floor((90 - lat_e[r + 1]) / step + 0.5)))) for r in range(h)]
    cols = [np.arange(int(np.floor(lon_e[c] / step + 0.5)), max(int(np.floor(lon_e[c] / step + 0.5)) + 1,
            int(np.floor(lon_e[c + 1] / step + 0.5)))) % ni for c in range(w)]
    # columns first (the same for every row), then rows
    cw = max(len(c) for c in cols)
    ci = np.array([np.pad(c, (0, cw - len(c)), mode="edge") for c in cols])
    byc = grid[:, ci].max(axis=2)                                     # (nj, w)
    for r in range(h):
        out[r] = byc[np.clip(rows[r], 0, nj - 1)].max(axis=0)
    return out


def low_tiles(F):
    """low_fields on the official maps' pixels: (EDR x 100 {FL: 600x900 uint8}, wx {FL: ...}, ground)."""
    import numpy as np
    edr, wx, gnd = low_fields(F)
    q = lambda v: np.where(v > 0, np.minimum(199, v // 2 * 2 + 1), 0).astype("uint8")   # steps of 0.02, as the official maps
    return ({fl: q(np.rint(gfs_on_wafs(v) * 100).astype(int)) for fl, v in edr.items()},
            {fl: gfs_on_wafs(v) for fl, v in wx.items()}, gfs_on_wafs(gnd))


def gfs_low_cycle(last, now):
    """(cycle, base URL) of the newest GFS run whose 0.5 degree file reaches the time `last`."""
    c = now.replace(minute=0, second=0, microsecond=0)
    c -= timedelta(hours=c.hour % 6)
    for k in range(1, 6):
        cyc = c - timedelta(hours=6 * k)
        hh, fhr = cyc.strftime("%H"), int((last - cyc).total_seconds() // 3600)
        for m in GFS_MIRRORS:
            b = m.format(ymd=cyc.strftime("%Y%m%d"), hh=hh)
            try:
                http_get(b + GFS_LOW_FILE.format(hh=hh, fhr=fhr) + ".idx", timeout=30, tries=2)
            except Exception:
                continue
            return cyc, b
    return None, None


def fetch_low(valid, now):
    """{valid time: low_tiles} for each time from one GFS run; a time GFS couldn't give takes
    the nearest time it could. {} when nothing loaded."""
    import tempfile
    from concurrent.futures import ThreadPoolExecutor
    cycle, base = gfs_low_cycle(max(valid), now)
    if cycle is None:
        log("  no GFS run for the levels below FL140")
        return {}, None
    got = {}
    with tempfile.TemporaryDirectory() as work:
        def one(t):
            fhr = int((t - cycle).total_seconds() // 3600)
            if fhr < 0:
                return t, None
            sub = os.path.join(work, t.strftime("%H%d"))
            os.makedirs(sub, exist_ok=True)
            try:
                return t, low_tiles(fetch_gfs_low(base + GFS_LOW_FILE.format(hh=cycle.strftime("%H"), fhr=fhr), sub))
            except Exception as e:
                log(f"  below FL140 for {t:%d %b %H:%MZ} didn't load: {e}")
                return t, None
        with ThreadPoolExecutor(3) as ex:
            for t, v in ex.map(one, valid):
                if v is not None:
                    got[t] = v
    if not got:
        return {}, cycle
    return {t: got[min(got, key=lambda g: abs((g - t).total_seconds()))] for t in valid}, cycle


def fit_to_official(est_vals, off_vals, default=None):
    """Match the upper distribution of the estimate to the official forecast's.
    Returns (a, b) for ln(official) = a + b * ln(estimate). The official values are
    blank below WAFS_MIN, so only the quantiles above that are used."""
    import numpy as np
    default = default or EST_TO_WAFS
    e, o = np.asarray(est_vals, float), np.asarray(off_vals, float)
    ok = ~(np.isnan(e) | np.isnan(o))
    e, o = e[ok], o[ok]
    shown = float(np.mean(o >= WAFS_MIN)) if o.size else 0.0
    if o.size < 5000 or shown < 0.005:
        return default
    qs = [q for q in (99.95, 99.9, 99.7, 99.5, 99, 98, 97, 95, 92, 90, 85, 80, 70) if q / 100 > 1 - shown * 0.95]
    if len(qs) < 3:
        return default
    b, a = np.polyfit(np.log(np.maximum(np.percentile(e, qs), 1e-4)), np.log(np.percentile(o, qs)), 1)
    return (float(a), float(b)) if 0.3 < b < 3 else default


def rescale_values(e, fit):
    import numpy as np
    return np.minimum(EDR_MAX, np.exp(fit[0] + fit[1] * np.log(np.maximum(e, 1e-4))))


def rescale(edr, fit):
    """Apply an (a, b) fit to {hpa: Crop} of estimated EDR."""
    return {p: Crop(c.lats, c.lons, rescale_values(c.data, fit).astype("float32")) for p, c in edr.items()}


def paired(est, wafs, step=3):
    """Estimate and official values at the same places, for fit_to_official."""
    import numpy as np
    efl = {p: hpa_to_fl(p) for p in est}
    e, o = [], []
    for fl, w in wafs.items():
        p = min(efl, key=lambda q: abs(efl[q] - fl))
        if abs(efl[p] - fl) <= 15:
            e.append(est[p].data[::step, ::step].ravel())
            o.append(w[::step, ::step].ravel())
    return np.concatenate(e), np.concatenate(o)


def blend_official(est, wafs):
    """Official values where the images show any; the estimate, held below what the
    images would have shown, elsewhere. est: {hpa: Crop}; wafs: {flight level: array}.
    Returns {hpa: Crop} on the estimate's levels."""
    import numpy as np
    efl = {p: hpa_to_fl(p) for p in est}
    at = {}
    for fl, w in wafs.items():            # fill each official level from the nearest estimate level
        e = est[min(efl, key=lambda p: abs(efl[p] - fl))].data
        seen = np.nan_to_num(w) >= WAFS_MIN
        at[fl] = np.where(seen, w, np.where(np.isnan(w), e, np.minimum(e, WAFS_MIN - 0.01)))
    fls = sorted(at)
    out = {}
    for p, crop in est.items():
        f = efl[p]
        lo = max([x for x in fls if x <= f], default=fls[0])
        hi = min([x for x in fls if x >= f], default=fls[-1])
        k = 0.0 if hi == lo else (f - lo) / (hi - lo)
        out[p] = Crop(crop.lats, crop.lons, ((1 - k) * at[lo] + k * at[hi]).astype("float32"))
    return out


LEARN_MIN_HOURS = 4     # official times needed before the estimate is learned from them
LEARN_STEP = 2          # every 2nd grid point goes into the training set
LEARN_BELOW = 0.08      # stands in for "below what the maps show" when learning
LEARN_SMOOTH = 3        # the model's output is averaged over 3x3 grid points; point by point it is too speckled


def smooth(a, k=LEARN_SMOOTH):
    """Mean over k x k grid points."""
    import numpy as np
    from numpy.lib.stride_tricks import sliding_window_view
    return sliding_window_view(np.pad(a, k // 2, mode="edge"), (k, k)).mean(axis=(2, 3))


def model_field(gbm, feat):
    """The model's smoothed output for one level. feat: predictors [n, ny, nx]."""
    return smooth(gbm.predict(feat.reshape(feat.shape[0], -1).T).reshape(feat.shape[1:]))


def learn_grids(feats, edr, wafs):
    """One official time in full, for checking: [(predictors, official EDR, formula EDR)] per official level."""
    efl = {p: hpa_to_fl(p) for p in feats}
    out = []
    for fl, w in wafs.items():
        p = min(efl, key=lambda q: abs(efl[q] - fl))
        if abs(efl[p] - fl) <= 15:
            out.append((feats[p], w, edr[p].data))
    return out


def learn_rows(feats, wafs, step=LEARN_STEP):
    """Training rows from one official time: predictors and the official EDR at the
    same places, on the estimate level nearest each official flight level."""
    import numpy as np
    efl = {p: hpa_to_fl(p) for p in feats}
    X, y = [], []
    for fl, w in wafs.items():
        p = min(efl, key=lambda q: abs(efl[q] - fl))
        if abs(efl[p] - fl) <= 15:
            f = feats[p][:, ::step, ::step]
            x, o = f.reshape(f.shape[0], -1).T, w[::step, ::step].ravel()
            ok = ~np.isnan(o)
            X.append(x[ok])
            y.append(o[ok])
    return (np.concatenate(X), np.concatenate(y)) if X else None


def quantile_map(pred, official):
    """How to turn the model's output into EDR with the official forecast's own
    distribution: (model quantiles, official quantiles, model value where the maps start)."""
    import numpy as np
    qs = np.concatenate([np.linspace(1, 99, 197), np.linspace(99.05, 99.99, 95)])
    shown = float(np.mean(official >= WAFS_MIN))
    return np.percentile(pred, qs), np.percentile(official, qs), float(np.percentile(pred, 100 * (1 - shown)))


def apply_map(pred, qmap):
    """Model output -> EDR. Below what the maps show, a smooth fall-off that stays under WAFS_MIN."""
    import numpy as np
    qp, qo, start = qmap
    v = np.interp(pred, qp, qo)
    low = np.minimum(WAFS_MIN - 0.01, WAFS_MIN * np.exp(np.minimum(pred - start, 0.0)))
    return np.minimum(EDR_MAX, np.where(v >= WAFS_MIN, v, low))


def skill(est, official, thr):
    """(share of official values >= thr that the estimate also has >= thr, share of the
    estimate's >= thr that are official too), or None if there is too little to count."""
    import numpy as np
    e, o = np.asarray(est) >= thr, np.asarray(official) >= thr
    if o.sum() < 50 or e.sum() < 50:
        return None
    return float((e & o).sum() / o.sum()), float((e & o).sum() / e.sum())


def learn_estimate(state):
    """Learn the estimate from this run's official times: boosted trees from the GFS
    predictors to the official EDR, for this route's own region and weather. Every
    fourth official time is held back, to set the scale and to score the result.
    Returns the model, or None (no scikit-learn, or too little official data), in
    which case the fixed formula is used."""
    if not state.get("learn_dirty"):
        return state.get("model")
    state["learn_dirty"] = False
    rows = state.get("rows", [])
    if len(rows) < LEARN_MIN_HOURS:
        return None
    try:
        from sklearn.ensemble import HistGradientBoostingRegressor
    except ImportError:
        if not state.get("learn_warned"):
            log("  scikit-learn isn't installed, so the estimate uses the fixed formula")
            state["learn_warned"] = True
        return None
    import numpy as np
    held = [r[2] for r in rows if r[2]]
    Xa, oa = (np.concatenate([r[k] for r in rows if not r[2]]) for k in (0, 1))
    ok = [~np.isnan(o) for grids in held for _, o, _ in grids]
    ob = np.concatenate([o[k] for (_, o, _), k in zip((g for grids in held for g in grids), ok)])
    if not held or float(np.mean(ob >= WAFS_MIN)) < 0.005 or ob.size < 5000:
        return None
    target = lambda o: np.where(o >= WAFS_MIN, np.log(np.maximum(o, WAFS_MIN)), math.log(LEARN_BELOW))
    gbm = HistGradientBoostingRegressor(max_iter=150, learning_rate=0.1, max_leaf_nodes=63).fit(Xa, target(oa))
    flat = [g for grids in held for g in grids]
    pb = np.concatenate([model_field(gbm, f)[k] for (f, _, _), k in zip(flat, ok)])
    eb = np.concatenate([e[k] for (_, _, e), k in zip(flat, ok)])
    qmap = quantile_map(pb, ob)
    learned, formula = apply_map(pb, qmap), rescale_values(eb, state["fit"])
    score = {f"{thr:.2f}": {"learned": skill(learned, ob, thr), "formula": skill(formula, ob, thr)} for thr in (0.14, 0.20, 0.30)}
    a, b = score["0.20"]["learned"], score["0.20"]["formula"]
    if a is None or (b is not None and sum(a) < sum(b)):
        log("  the learned estimate did no better than the formula on the held-back times; keeping the formula")
        state["model"] = None
        return None
    log(f"  estimate learned from {len(rows) - len(held)} official times ({Xa.shape[0]:,} points). On {len(held)} more held back, "
        f"moderate or worse: finds {a[0]:.0%}, right {a[1]:.0%}"
        + (f" (formula: finds {b[0]:.0%}, right {b[1]:.0%})" if b else ""))
    state["model"] = (gbm, qmap)
    state["model_score"] = {"official_times": len(rows) - len(held), "held_back": len(held), "points": int(Xa.shape[0]),
                            "skill": {k: {m: (None if s is None else [round(s[0], 3), round(s[1], 3)]) for m, s in v.items()}
                                      for k, v in score.items()}}
    return state["model"]


def learned_edr(model, feats, like):
    """Apply the learned estimate to one time. feats: {hpa: predictors}; like: {hpa: Crop}."""
    import numpy as np
    gbm, qmap = model
    out = {}
    for p, crop in like.items():
        out[p] = Crop(crop.lats, crop.lons, apply_map(model_field(gbm, feats[p]), qmap).astype("float32"))
    return out


def with_official(valid, edr, cb, use, state, feats=None):
    """Blend one valid time with the official forecast if there is one. Where there is
    none, use the estimate learned from the official times (given feats), or else the
    formula rescaled to them. state carries the fit, the model and what was used."""
    state.setdefault("fit", EST_TO_WAFS)
    if not use:
        return edr, cb
    ref = next(iter(edr.values()))
    got = None
    if not state.get("broken"):
        try:
            got = fetch_wafs_hour(valid, ref.lats, ref.lons)
        except WafsMapError as e:
            log(f"WARNING: can't read NOAA's WAFS maps ({e}). Using the estimate only.")
            state["broken"] = str(e)
    if got is None:
        model = learn_estimate(state) if feats else None
        if model:
            state.setdefault("learned_times", []).append(valid)
            return learned_edr(model, feats, edr), cb
        return rescale(edr, state["fit"]), cb
    w_edr, w_cb, run = got
    e, o = paired(edr, w_edr)
    state.setdefault("e", []).append(e)
    state.setdefault("o", []).append(o)
    import numpy as np
    state["fit"] = fit_to_official(np.concatenate(state["e"]), np.concatenate(state["o"]), state["fit"])
    if feats:
        got_rows, rows = learn_rows(feats, w_edr), state.setdefault("rows", [])
        if got_rows:                      # every fourth official time is kept whole and held back
            rows.append((None, None, learn_grids(feats, edr, w_edr)) if len(rows) % 4 == 2 else got_rows + (None,))
            state["learn_dirty"] = True
    state.setdefault("times", []).append(valid)
    state.setdefault("runs", set()).add(run)
    if w_cb is not None:
        cb = Crop(ref.lats, ref.lons, np_nan_to_zero(w_cb))
        state["cb"] = True
    return blend_official(rescale(edr, state["fit"]), w_edr), cb


def np_nan_to_zero(a):
    import numpy as np
    return np.nan_to_num(a).astype("float32")


# ------------------------------------------- GTG-style estimate from the GFS forecast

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


PREDICTORS = ("ellrod1", "brown2", "frontRi", "shear", "deformation", "stability", "speed", "theta_gradient",
              "divergence", "vorticity", "mountain_wave", "storm", "latitude", "level")


def cat_parts(u, v, t, hpa, lats, lons):
    """The pieces the turbulence indices are built from, at level hpa. u, v, t:
    {hpa: 2-D array}. Vertical differences use the levels above and below; None if
    either is missing."""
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
    n2 = np.maximum(9.80665 / theta(hpa) * (theta(pa) - theta(pb)) / dz, 1e-6)
    ri = n2 / np.maximum(shear ** 2, 1e-9)
    ux, uy = gradients(u[hpa], lats, lons)
    vx, vy = gradients(v[hpa], lats, lons)
    tx, ty = gradients(theta(hpa), lats, lons)
    de = np.hypot(ux - vy, vx + uy)
    absvort = vx - uy + 2 * 7.292e-5 * np.sin(np.radians(np.asarray(lats, float)))[:, None]
    tgrad = np.hypot(tx, ty)
    front = np.abs(tx * tx * ux + ty * ty * vy + tx * ty * (vx + uy)) / np.maximum(tgrad, 1e-9)
    return {"ellrod1": shear * de, "brown2": np.sqrt(0.3 * absvort ** 2 + de ** 2) * shear ** 2,
            "frontRi": front / ri, "shear": shear, "deformation": de, "stability": n2,
            "speed": np.hypot(u[hpa], v[hpa]), "theta_gradient": tgrad, "divergence": np.abs(ux + vy),
            "vorticity": np.abs(absvort)}


def cat_indices(u, v, t, hpa, lats, lons):
    """Clear-air turbulence indices at level hpa:
      ellrod1  vertical wind shear * deformation
      brown2   sqrt(0.3 * absolute vorticity^2 + deformation^2) * shear^2
      frontRi  frontogenesis / Richardson number"""
    parts = cat_parts(u, v, t, hpa, lats, lons)
    return parts and {n: parts[n] for n in INDEX_STATS}


def predictors(parts, hpa, lats, mwt_x, storm):
    """What the learned estimate sees at one level, as an array [len(PREDICTORS), ny, nx].
    mwt_x: terrain roughness * low-level wind; storm: deep convective cloud cover, 0 to 1."""
    import numpy as np
    ln = lambda a: np.log(np.maximum(a, 1e-30))
    shape = parts["speed"].shape
    full = lambda a: np.broadcast_to(np.asarray(a, float), shape)
    rows = [ln(parts[n]) for n in ("ellrod1", "brown2", "frontRi", "shear", "deformation", "stability")]
    rows += [parts["speed"], ln(parts["theta_gradient"]), parts["divergence"], parts["vorticity"],
             ln(np.maximum(full(mwt_x), 1.0)), full(storm), full(np.abs(np.asarray(lats, float))[:, None]), full(hpa)]
    return np.stack(rows).astype("float32")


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


def pick_gfs_records(recs, hpa=None):
    """Wind and temperature on WIND_HPA levels (or those given), the low-level wind and terrain height
    for mountain waves, and the convective-cloud records."""
    hpa = hpa or WIND_HPA
    out = []
    for r in recs:
        m = LEVEL_RE.match(r.level)
        if r.var in ("UGRD", "VGRD", "TMP") and m and float(m.group(1)) in hpa:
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


def fetch_gfs_file(url, win, workdir, hpa=None):
    """Download and decode the wind and convective-cloud records of one GFS file."""
    from concurrent.futures import ThreadPoolExecutor
    recs = pick_gfs_records(parse_idx(http_get(url + ".idx", timeout=60).decode("utf-8", "replace")), hpa)
    if not recs:
        return []
    with ThreadPoolExecutor(6) as ex:
        parts = list(ex.map(lambda se: http_get(url, rng=se, timeout=180), merged_ranges(recs)))
    path = os.path.join(workdir, os.path.basename(url) + ".sub")
    with open(path, "wb") as f:
        for part in parts:
            f.write(part)
    with GRIB_LOCK:                          # downloads may overlap; decoding takes turns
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


def gfs_hour_fields(pairs, want_predictors=False):
    """Turn one forecast hour's decoded records into ({hpa: EDR Crop}, storm Crop or None),
    and with want_predictors also {hpa: predictors array} for the learned estimate."""
    import numpy as np
    lev, single, ref = sort_gfs(pairs)
    u, v, t = lev["UGRD"], lev["VGRD"], lev["TMP"]
    mwt, mwt_x = 0.0, 0.0
    if "HGT" in single and LOW_HPA in u and LOW_HPA in v and single["HGT"].data.shape == u[LOW_HPA].shape:
        rough, low = terrain_roughness(single["HGT"].data), np.hypot(u[LOW_HPA], v[LOW_HPA])
        mwt, mwt_x = mwt_edr(rough, low), rough * low
    top, cover, cb = single.get("PRES"), single.get("TCDC"), None
    if top is not None and cover is not None and top.data.shape == cover.data.shape:
        deep = top.data < CB_TOP_HPA * 100  # Pa; missing where there is no convective cloud
        cb = Crop(top.lats, top.lons, np.where(deep, np.nan_to_num(cover.data) / 100.0, 0.0).astype("float32"))
    edr, feats = {}, {}
    for p in sorted(u):
        parts = cat_parts(u, v, t, p, ref.lats, ref.lons) if p != LOW_HPA else None
        if parts is not None:
            edr[p] = Crop(ref.lats, ref.lons, np.maximum(cat_edr(parts), mwt).astype("float32"))
            if want_predictors:
                storm = cb.data if cb is not None and cb.data.shape == edr[p].data.shape else 0.0
                feats[p] = predictors(parts, p, ref.lats, mwt_x, storm)
    return (edr, cb, feats) if want_predictors else (edr, cb)


def gfs_hours_fields(cycle, base, hours, win, official=True, state=None):
    """Yield (valid time, {hpa: EDR Crop}, storm Crop or None, file names) for each forecast hour.
    With official, each hour is blended with NOAA's WAFS map images where they cover it."""
    state = {} if state is None else state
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
            learn = official and not state.get("official_only")
            edr, cb, feats = gfs_hour_fields(pairs, want_predictors=True) if learn else gfs_hour_fields(pairs) + (None,)
            if not edr:
                raise SystemExit(f"No wind records found for f{fhr:03d} at {base}")
            edr, cb = with_official(valid, edr, cb, official, state, feats)
            if state.get("official_only") and state.get("times") and valid not in state["times"]:
                log(f"  the official maps end at {max(state['times']):%d %b %H:%MZ}; stopping there")
                return
            yield valid, edr, cb, names


EST_NOTE = ("a GTG-style estimate from the NOAA GFS forecast (three clear-air turbulence indices and a "
            "mountain-wave term, scaled to match NOAA's GTG over the US)")


def gfs_source(cycle, files, has_cb, state=None):
    state = state or {}
    times = sorted(state.get("times", []))
    src = {
        "cycle": cycle, "coverage": 1.0, "files": files,
        "edr_vars": ["CAT: " + ", ".join(INDEX_STATS) + " from UGRD, VGRD, TMP",
                     "MWT: terrain roughness * %d mb wind" % LOW_HPA],
        "cb_vars": ["TCDC @ convective cloud layer, top above %d mb" % CB_TOP_HPA] if has_cb else [],
        "kind": "gfs-estimate",
        "provider": "GTG-style estimate from the NOAA GFS 0.25-degree forecast, scaled to NOAA's GTG",
        "note": f"Turbulence: {EST_NOTE}, cut along a great-circle track. It is not the official "
                "forecast. Storm strip: deep convective cloud in the GFS forecast.",
    }
    if times:
        fmt = lambda t: t.strftime("%Y-%m-%dT%H:%M:%SZ")
        src.update({
            "kind": "wafs-maps+gfs-estimate",
            "provider": "Official WAFS turbulence forecast (NOAA and UK Met Office) read from NOAA's public map "
                        "images, with a GFS-based estimate where the images show nothing",
            "official_from_utc": fmt(times[0]), "official_to_utc": fmt(times[-1]),
            "wafs_runs": sorted(r.strftime("%Y-%m-%dT%HZ") for r in state["runs"]),
            "estimate_fit": [round(x, 3) for x in state.get("fit", EST_TO_WAFS)],
            "edr_vars": ["WAFS EDR map images at FL" + ", FL".join(str(f) for f in WAFS_LEVELS)] + src["edr_vars"],
            "note": "Turbulence: the official WAFS forecast from NOAA and the UK Met Office, the same source "
                    f"Turbli uses, read from NOAA's public maps. Those maps show EDR from {WAFS_MIN:.2f} up in "
                    f"steps of 0.02, at 8 flight levels, for about two days ahead. Anything lighter, and "
                    f"any time the maps don't cover, is {EST_NOTE}. Cut along a great-circle track. "
                    + ("Storm strip: storm-cloud cover from the same official maps, or deep convective cloud "
                       "in the GFS forecast where they have none." if state.get("cb") else
                       "Storm strip: deep convective cloud in the GFS forecast."),
        })
        if state.get("model_score") and state.get("learned_times"):
            sk = state["model_score"]["skill"]["0.20"]["learned"]
            src["estimate_model"] = dict(state["model_score"], predictors=list(PREDICTORS))
            src["note"] = src["note"].replace(
                f"any time the maps don't cover, is {EST_NOTE}.",
                f"any time the maps don't cover, is an estimate from the NOAA GFS forecast. Inside the maps' "
                f"two days it is {EST_NOTE}. Beyond them it is learned in this run from the official maps for "
                f"this region: on official times held back as a check, it found {sk[0]:.0%} of the moderate-or-worse "
                f"turbulence, and {sk[1]:.0%} of what it called moderate or worse was.")
        if state.get("official_only"):
            src["note"] = src["note"].replace(
                f"Anything lighter, and any time the maps don't cover, is {EST_NOTE}.",
                f"The forecast stops where those maps end. Anything lighter than they show is {EST_NOTE}, "
                "and is never shown as more than smooth.")
        if state.get("cb"):
            src["cb_vars"] = ["WAFS cumulonimbus extent map images"] + src["cb_vars"]
    if state.get("broken"):
        src["problem"] = "NOAA's WAFS maps could not be read: " + state["broken"]
    return src


def collect_gfs(dep, arr, win, official=True):
    log("Looking for NOAA GFS runs:")
    cycle, base, hours = choose_gfs_cycle(dep, arr)
    log(f"Using run {cycle:%Y-%m-%d %HZ}, forecast hours {', '.join(str(h) for h in hours)}")
    edr_fields, cb_fields, used, state = {}, {}, [], {}
    for valid, edr, cb, names in gfs_hours_fields(cycle, base, hours, win, official, state):
        edr_fields[valid] = edr
        if cb is not None:
            cb_fields[valid] = cb
        used += names
    src = gfs_source(cycle, used, bool(cb_fields), state)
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
    times, edr_t, cb_t, used, levels, has_cb, state = [], [], [], [], None, False, {}
    state["official_only"] = not (args.beyond_official or args.estimate_only)
    for valid, edr, cb, names in gfs_hours_fields(cycle, base, hours, win, not args.estimate_only, state):
        levels = levels or sorted(edr, reverse=True)
        rows, cbs = sample_route(route, edr, cb, levels, args.corridor_km)
        times.append(valid.strftime("%Y-%m-%dT%H:%M:%SZ"))
        edr_t.append(rows)
        cb_t.append(cbs)
        used += names
        has_cb = has_cb or cb is not None
    src = gfs_source(cycle, [used[0], "...", used[-1]], has_cb, state)
    if state.get("times"):
        log(f"Official WAFS maps used for {len(state['times'])} of {len(times)} forecast times, "
            f"to {max(state['times']):%d %b %H:%MZ}. Estimate rescaled to them with ln fit {state['fit'][0]:.2f}, {state['fit'][1]:.2f}")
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
        "source": {k: v for k, v in src.items() if k != "cycle"} | {"run_utc": cycle.strftime("%Y-%m-%dT%HZ")},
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
        raise SystemExit("Give --dep with a time zone, e.g. 2030-01-15T21:00+00:00 or 2030-01-15T21:00Z.")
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
    ap.add_argument("--from", dest="origin", default="LHR")
    ap.add_argument("--to", dest="dest", default="SIN")
    ap.add_argument("--dep", help="scheduled departure with time zone, e.g. 2030-01-15T21:00+00:00")
    ap.add_argument("--duration", default="9h", help="flight time, e.g. 9h, 9h05, 545m")
    ap.add_argument("--flight", default="", help="label shown on the page, e.g. XX123")
    ap.add_argument("--cruise-fl", type=float, default=370)
    ap.add_argument("--climb-min", type=float, default=25)
    ap.add_argument("--descent-min", type=float, default=30)
    ap.add_argument("--step-min", type=float, default=5)
    ap.add_argument("--corridor-km", type=float, default=40,
                    help="take the highest value within this distance of the track (0 = nearest point)")
    ap.add_argument("--thresholds", default="", help="light,moderate,severe EDR (default 0.14,0.20,0.45)")
    ap.add_argument("--window-hours", type=float, default=0,
                    help="write the whole route for the next N hours instead of one flight, so the page "
                         "can show any flight between the two airports (GFS source only); "
                         "--dep, --duration and --flight then just set the page's starting flight")
    ap.add_argument("--mirror", metavar="DIR",
                    help="copy the official forecast maps for the next two days into DIR for the page to "
                         "read (needs pillow only), then stop")
    ap.add_argument("--mirror-winds", metavar="DIR",
                    help="copy GFS winds near cruise level for the next two days into DIR for the page "
                         "(needs pillow and eccodes), then stop")
    ap.add_argument("--site", default=os.environ.get("WTD_SITE", ""),
                    help="with --mirror or --mirror-winds: the published site's address, to take over what is still current")
    ap.add_argument("--beyond-official", action="store_true",
                    help="with --window-hours: keep going past the last official map (about two days ahead) "
                         "with an estimate learned from the official forecast. By default the file stops there.")
    ap.add_argument("--estimate-only", action="store_true",
                    help="don't read the official WAFS map images; use the GFS-based estimate throughout")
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
    if args.mirror_winds:
        mirror_winds(args.mirror_winds, site=args.site)
        return 0
    if args.mirror:
        mirror(args.mirror, site=args.site)
        return 0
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
    src = collect_gfs(dep, arr, win, not args.estimate_only) if args.source == "gfs" else collect_wafs(dep, arr, win, args)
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
            **{k: v for k, v in src.items() if k not in ("cycle", "coverage", "edr_fields", "cb_fields")},
            "run_utc": cycle.strftime("%Y-%m-%dT%HZ"),
            "coverage": round(cov, 3),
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
