#!/usr/bin/env python3
"""Did a past flight go round the rough air? For each stored path, compare the official
forecast issued before that flight along the path it flew with the same forecast along
the straight line between the airports, at the levels it flew.

Used by tools/tracks.py, which keeps the answer in each track ("avoid"). NOAA serves
past forecast maps for about a week, so a flight has to be scored within days. Needs
numpy and pillow (through gtg_route); tracks.py carries on without it if they're missing.
"""
import math
import os
import sys
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

CRUISE_FROM = 250       # only the part of the flight at or above this flight level is compared
STEPS = 200
COVER = 0.6             # a path needs this share seen (legs under 400 km) to be scored
MAX_AGE_DAYS = 6


def km(a, b):
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 12742 * math.asin(min(1, math.sqrt(h)))


def gc(a, b, f):
    """The point a share f of the way from a to b along the great circle."""
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    A = (math.cos(la1) * math.cos(lo1), math.cos(la1) * math.sin(lo1), math.sin(la1))
    B = (math.cos(la2) * math.cos(lo2), math.cos(la2) * math.sin(lo2), math.sin(la2))
    w = math.acos(max(-1, min(1, sum(x * y for x, y in zip(A, B)))))
    if w < 1e-9:
        return [a[0], a[1]]
    p = [(math.sin((1 - f) * w) * x + math.sin(f * w) * y) / math.sin(w) for x, y in zip(A, B)]
    return [math.degrees(math.asin(max(-1, min(1, p[2])))), math.degrees(math.atan2(p[1], p[0]))]


def resample(path, n=STEPS):
    """(n + 1 points evenly spaced along a path of [lat, lon], its length in km)."""
    d = [0.0]
    for i in range(1, len(path)):
        d.append(d[-1] + km(path[i - 1], path[i]))
    out, j = [], 1
    for q in range(n + 1):
        s = d[-1] * q / n
        while j < len(path) - 1 and d[j] < s:
            j += 1
        seg = d[j] - d[j - 1]
        out.append(gc(path[j - 1], path[j], (s - d[j - 1]) / seg if seg > 0 else 0))
    return out, d[-1]


def cover(path):
    legs = [km(path[i - 1], path[i]) for i in range(1, len(path))]
    return sum(x for x in legs if x < 400) / (sum(legs) or 1)


def level_at(prof, f):
    v = prof[0][1]
    for at, fl in prof:
        if at <= f:
            v = fl
        else:
            break
    return v


def cruise_profile(levels):
    """Hand-entered cruise levels [[share, FL]] with a short climb and descent added."""
    return [[0, 0]] + [[max(at, 0.04), fl] for at, fl in levels] + [[0.95, 0]]


def compare(flown, direct, prof, t0, t1, value):
    """Minutes of light-or-worse and moderate-or-worse, and the peak, on both paths.
    value(lat, lon, flight level, unix time) is the forecast EDR, or None off the maps."""
    n, step, out = len(flown) - 1, (t1 - t0) / 60 / (len(flown) - 1), {}
    for key, path in (("flown", flown), ("direct", direct)):
        light = mod = peak = 0.0
        for i, p in enumerate(path):
            f = i / n
            fl = level_at(prof, f)
            if fl < CRUISE_FROM:
                continue
            v = value(p[0], p[1], fl, t0 + f * (t1 - t0))
            if v is None:
                continue
            light += step * (v >= 0.14)
            mod += step * (v >= 0.2)
            peak = max(peak, v)
        out[key] = {"light": round(light), "moderate": round(mod), "peak": round(peak, 2)}
    return out


def forecast_before(t0, t1):
    """value(lat, lon, fl, t) from the official maps of the newest run at least three
    hours before takeoff, and that run's name. (None, None) if NOAA no longer has them."""
    import numpy as np
    import gtg_route as g
    start = datetime.fromtimestamp(t0, timezone.utc)
    v = start.replace(minute=0, second=0, microsecond=0)
    v -= timedelta(hours=v.hour % 3)
    imgs, run = {}, None
    while v.timestamp() < t1 + 3 * 3600:
        got = g.fetch_wafs_images(v, start - timedelta(hours=3))
        if got:
            imgs[v.timestamp()], run = got[0], run or got[2]
        v += timedelta(hours=3)
    ts, lv = sorted(imgs), list(g.WAFS_LEVELS)
    if len(ts) < 2 or ts[0] > t0 or ts[-1] < t1:
        return None, None

    def value(lat, lon, fl, t):
        row, col = g.wafs_pixels(np.array([lat]), np.array([lon]))
        r, c = int(row[0]), int(col[0])
        if r < 0:
            return None
        k = max(0, min(len(ts) - 2, sum(1 for x in ts if x <= t) - 1))
        w = max(0.0, min(1.0, (t - ts[k]) / (ts[k + 1] - ts[k])))
        j = max(0, min(len(lv) - 2, sum(1 for x in lv if x <= fl) - 1))
        u = max(0.0, min(1.0, (fl - lv[j]) / (lv[j + 1] - lv[j])))
        px = lambda tt, l: float(imgs[tt][l][max(0, r - 1):r + 2, [(c - 1) % 900, c, (c + 1) % 900]].max())
        return sum(a * b * px(tt, l) for tt, a in ((ts[k], 1 - w), (ts[k + 1], w)) for l, b in ((lv[j], 1 - u), (lv[j + 1], u)))
    return value, run.strftime("%Y-%m-%dT%HZ")


def add_avoid(files, airports, now, log=print, forecast=forecast_before):
    """Score each recent, full enough path that has no score yet. files is {flight: dict};
    airports is {code: (lat, lon)}."""
    for name, d in files.items():
        a, b = airports.get(d.get("from")), airports.get(d.get("to"))
        last = {s["first"]: s.get("last") for s in d.get("seen") or []}
        for t in d.get("tracks", []):
            if "avoid" in t or not t.get("day") or now - t["day"] / 1000 > MAX_AGE_DAYS * 86400 or not a or not b:
                continue
            path = [list(a)] + t["pts"] + [list(b)]
            if not t.get("hand") and cover(path) < COVER:
                continue
            flown, length = resample(path)
            direct, straight = resample([list(a), list(b)])
            t0 = t["day"] // 1000
            t1 = t.get("end") or last.get(t0) or t0 + length / 830 * 3600 + 1200
            prof = t.get("prof") or (cruise_profile(d["levels"]) if t.get("hand") and d.get("levels") else cruise_profile([[0, 360]]))
            try:
                value, run = forecast(t0, t1)
            except Exception as e:
                log(f"  {name}: couldn't read the forecast of that day: {e!r}")
                continue
            if value is None:
                t["avoid"] = None          # NOAA no longer has it; don't ask again
                continue
            t["avoid"] = dict(compare(flown, direct, prof, t0, t1, value), run=run, extra_km=round(length - straight),
                              off_km=round(max(min(km(p, q) for q in direct[::4]) for p in flown[::4])))
            log(f"  {name}: {run} forecast, flown {t['avoid']['flown']} against straight {t['avoid']['direct']}")
