#!/usr/bin/env python3
"""How often the forecast was right: pilots' own reports against what WTD showed before the flight took off.

    python tools/accuracy.py score FILE WORK    (every past day not in FILE yet, newest first, for up to MINUTES)
    python tools/accuracy.py publish OUT        (FILE from the branch "accuracy", summed up for the page)

Run once a day by .github/workflows/routes.yml, once the day before's flights are in WORK (tools/all_routes.py). Only counts
are kept, a line a day, on the branch "accuracy": no flight numbers, no reports. Three questions:

"point"     every report from FL140 up: what did the newest official maps out before that moment say at that place and height?
"route"     each report tied to the airline flight that made it (by the call sign, else the one flight of that aircraft type at
            that place, time and height: right for 96 of 96 with a known call sign on 28 Dec): what did the maps out when it took off
            say for that minute of the flight, on the way the same flight number flew the time before, which is what WTD draws?
"straight"  the same on the shortest path, as apps without past routes draw it.

The forecast is read as the page reads it: moderate or worse from any of 3x3 map pixels, else their average (reading); a straight line between levels, two maps blended in time
(betweenMaps in site/app.js), but from the official levels alone and without moving patches between maps. Days after the learned model came
into use are scored on the maps with it (Maps.shown_on), earlier ones on NOAA's own, as they were shown.
Limits: nearly all reports are from North America, and pilots say little when it is smooth.
"""
import collections
import json
import math
import os
import re
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(HERE, "..")]
import all_routes as ar  # noqa: E402
import gtg_route as g  # noqa: E402
from avoid import gc  # noqa: E402
from pireps import category  # noqa: E402

SITE = os.environ.get("WTD_SITE", "https://ryanlleung.github.io/WTD")
CODE = 2                # raise it when the way of scoring changes: every day NOAA still has is scored again
DAYS = 27               # reports are served 30 days back, maps about as long
MINUTES = 60            # per run of the tool; the rest of the days wait for the next
RATE = 1.3              # requests a second to the report service, which allows 100 a minute
MIN_FL = 140            # the official maps begin here
OUT_H = 5               # a run's maps are out this long after it
LIMITS = (0.14, 0.20, 0.45)
CALM, MORE = 0.12, 0.6  # as in site/app.js
NEAR, LATE, OFF_FL = 60, 900, 20        # a report fits a flight within these km, seconds and flight levels
SURE, CLEAR = 3, 1      # how good the best fit must be, and how much better than the next
API = "https://aviationweather.gov/api/data/pirep?format=json&age={}&date={}&bbox={}"
# Where the reports are, an hour at a time; the rest of the world, six hours at a time.
BUSY = [(20, -180, 45, -100), (20, -100, 38, -60), (38, -100, 45, -60), (45, -180, 68, -90), (45, -90, 68, -45), (45, -45, 68, 0), (20, -60, 45, 0)]
QUIET = [(-90, -180, 20, 0), (-90, 0, 0, 180), (0, 0, 90, 180)]


# ---- the reports ----

class Service:
    """The report service, no faster than it allows. An empty answer is an answer."""
    def __init__(self):
        self.lock, self.next, self.missed = threading.Lock(), 0.0, 0

    def __call__(self, end, age, box):
        url = API.format(age, end, ",".join(f"{x:g}" for x in box))
        for k in range(4):
            with self.lock:
                at = self.next = max(self.next + 1 / RATE, time.time())
            time.sleep(max(0, at - time.time()))
            try:
                with g.urllib.request.urlopen(g.urllib.request.Request(url, headers={"User-Agent": "wtd-turbulence"}), timeout=40) as r:
                    text = r.read().decode("utf-8", "replace")
                return json.loads(text) if text.strip() else []
            except Exception:
                time.sleep(2 * 2 ** k)
        self.missed += 1
        return []


def split_box(get, end, age, box, depth=0):
    """A box that comes back full (400 reports) is asked again in quarters."""
    got = get(end, age, box)
    if len(got) < 400 or depth > 6:
        return got
    a, o, c, p = box
    m, n = (a + c) / 2, (o + p) / 2
    return [r for b in ((a, o, m, n), (a, n, m, p), (m, o, c, n), (m, n, c, p)) for r in split_box(get, end, age, b, depth + 1)]


def reports(day, get=None):
    """One UTC day's reports that say how bumpy it was: [[lat, lon, FL, time, category, type or "", call sign or ""]]."""
    get = get or Service()
    name = lambda h: (day + timedelta(hours=h)).strftime("%Y%m%d_%H%M")
    jobs = [(name(h), 1, b) for h in range(1, 25) for b in BUSY] + [(name(h), 6, b) for h in (6, 12, 18, 24) for b in QUIET]
    with ThreadPoolExecutor(8) as ex:
        rows = [r for part in ex.map(lambda j: split_box(get, *j), jobs) for r in part]
    if getattr(get, "missed", 0) > 5:
        raise RuntimeError(f"{get.missed} requests for reports got no answer")
    out, t0 = {}, day.timestamp()
    for r in rows:
        cat, fl, t = category(r.get("tbInt1"), r.get("tbInt2")), r.get("fltLvl") or 0, r.get("obsTime") or 0
        if cat is None or fl < MIN_FL or fl > 450 or not t0 <= t < t0 + 86400 or r.get("lat") is None or r.get("lon") is None:
            continue
        raw = r.get("rawOb") or ""
        said = re.match(r"(?:ARP\s+)?([A-Z]{3})0*([1-9]\d{0,3})\s", raw) if r.get("pirepType") == "AIREP" else None
        out[raw, t] = [r["lat"], r["lon"], fl, t, cat, (r.get("acType") or "").strip(), said[1] + said[2] if said else ""]
    return list(out.values())


# ---- the maps ----

class Maps:
    """The official maps, by the moment they are for and the last moment they could have come out."""
    def __init__(self, fetch=None):
        self.fetch, self.kept = fetch or g.fetch_wafs_levels, {}

    @staticmethod
    def shown_on(day):
        """The maps as WTD showed them on that day: with the model of tools/learn_bumps.py laid on them since it is in use, else as NOAA made them."""
        try:
            ix = json.loads(g.http_get(f"{SITE}/data/bumps/index.json", timeout=30))
            model = g.bump_model(SITE) if ix.get("better") and ix.get("since", "9") < f"{day:%Y-%m-%d}" else None
        except Exception:
            model = None                   # not published
        if model is None:
            return Maps()

        def fetch(run, h):
            edr = g.fetch_wafs_levels(run, h)
            return edr and {**edr, **g.bump_levels(edr, *g.fetch_between(run, h, g.LEVEL_HPA), model)}
        return Maps(fetch)

    def get(self, valid, known):
        """8 levels x 600 x 900 of EDR (0 calm) from the newest run out at `known`; None if NOAA has none."""
        run = min(valid - timedelta(hours=6), known - timedelta(hours=OUT_H))
        run = run.replace(hour=run.hour // 6 * 6, minute=0, second=0, microsecond=0)
        for r in (run, run - timedelta(hours=6)):
            h = round((valid - r).total_seconds() / 3600)
            if h > 48:
                break
            if (r, h) not in self.kept:
                got = self.fetch(r, h)
                self.kept[r, h] = None if got is None else np.stack([reading(got[fl]) for fl in g.WAFS_LEVELS])
            if self.kept[r, h] is not None:
                return self.kept[r, h]
        return None

    def read(self, lat, lon, fl, t, known):
        """The EDR shown for a place, height and moment (epoch s), from the maps out at `known`; None without maps."""
        at = datetime.fromtimestamp(t, timezone.utc)
        v = at.replace(hour=at.hour // 3 * 3, minute=0, second=0, microsecond=0)
        known = datetime.fromtimestamp(known, timezone.utc)
        a, b = self.get(v, known), self.get(v + timedelta(hours=3), known)
        row, col = g.wafs_pixels(np.array([lat]), np.array([lon]))
        if a is None or b is None or row[0] < 0:
            return None
        return shown(a[:, row[0], col[0]], b[:, row[0], col[0]], (t - v.timestamp()) / 10800, fl)


def nine(img, two):
    """The 3x3 pixels round each one, put together two at a time."""
    p = np.pad(np.asarray(img, np.float32), ((1, 1), (0, 0)), mode="edge")
    p = two(two(p[:-2], p[1:-1]), p[2:])
    return two(two(np.roll(p, 1, 1), p), np.roll(p, -1, 1))


def reading(img):
    """What the page takes for the route (tileBumps in site/app.js): the highest of the 3x3 pixels if that is moderate or worse, else
    their average, calm counting as CALM. The highest alone (until 30 Dec 2026) called much smooth air light."""
    top = nine(img, np.maximum)
    mean = np.round(nine(np.where(np.asarray(img) > 0, img, CALM), np.add) / 9, 3)
    return np.where(top >= LIMITS[1] - 1e-6, top, np.where(top > 0, mean, 0)).astype(np.float32)


def shown(a, b, w, fl):
    """Two maps' values at the official levels -> the value the page shows a share w of the way between them at a flight level."""
    L = list(g.WAFS_LEVELS)
    k = max(0, min(len(L) - 2, sum(x <= fl for x in L) - 1))
    s = min(1.0, max(0.0, (fl - L[k]) / (L[k + 1] - L[k])))
    out = 0.0
    for j, share in ((k, 1 - s), (k + 1, s)):
        x, y = (float(q) if q > 0 else CALM for q in (a[j], b[j]))
        out += share * (x * (1 - w) + y * w + MORE * w * (1 - w) * abs(x - y))
    return out


def grade(v):
    return sum(v >= x - 1e-6 for x in LIMITS)


# ---- the flights ----

def unpack(text):
    """Google's encoded polyline -> [(whole number, whole number)] (polyline in tools/all_routes.py)."""
    out, x, y, vals, v, k = [], 0, 0, [], 0, 0
    for ch in text:
        b = ord(ch) - 63
        v |= (b & 31) << k
        k += 5
        if b < 32:
            vals.append(~(v >> 1) if v & 1 else v >> 1)
            v = k = 0
    for i in range(0, len(vals) - 1, 2):
        x, y = x + vals[i], y + vals[i + 1]
        out.append((x, y))
    return out


def km(a, b):
    a, b = np.radians(a), np.radians(b)
    h = np.sin((b[..., 0] - a[..., 0]) / 2) ** 2 + np.cos(a[..., 0]) * np.cos(b[..., 0]) * np.sin((b[..., 1] - a[..., 1]) / 2) ** 2
    return 12742 * np.arcsin(np.sqrt(np.minimum(1, h)))


class Way:
    """A path with the share of the flight's time at each point (every 15 km; the first and last 200 km are flown slower)."""
    def __init__(self, pts, straight=False):
        if straight:
            pts = [gc(*pts, k / 40) for k in range(41)]
        p = np.array(pts, float)
        p[:, 1] = np.degrees(np.unwrap(np.radians(p[:, 1])))
        out = [p[:1]]
        for a, b in zip(p[:-1], p[1:]):
            n = max(1, math.ceil(km(a, b) / 15))
            out.append(a + (b - a) * (np.arange(1, n + 1) / n)[:, None])
        self.p = np.concatenate(out)
        d = np.r_[0, np.cumsum(km(self.p[:-1], self.p[1:]))]
        mid = (d[1:] + d[:-1]) / 2
        c = np.r_[0, np.cumsum(np.diff(d) / np.clip(0.45 + 0.55 * np.minimum(mid, d[-1] - mid) / 200, 0.45, 1))]
        self.km, self.f = float(d[-1]), c / (c[-1] or 1)

    def at(self, f):
        return float(np.interp(f, self.f, self.p[:, 0])), (float(np.interp(f, self.f, self.p[:, 1])) + 180) % 360 - 180


class Flights:
    """The flights in the air on one day whose path, takeoff and landing are known, and each one's earlier path."""
    def __init__(self, ways, t0):
        self.rows, self.ways, self.by_no = [], {}, collections.defaultdict(list)
        for pair, nos in ways.items():
            for no, rs in nos.items():
                for i, r in enumerate(rs):
                    if r[0] and r[1] and r[3] and r[1] > t0 and r[0] < t0 + 86400:
                        old = next((q for q in rs[i + 1:] if q[3] and q[5] < r[0] - 6 * 3600), None) if no else None
                        self.by_no[no].append(len(self.rows))
                        self.rows.append((r[0], r[1], r[2].split(" ")[0], pair, no, r[3], r[4], old))
        self.t0, self.t1 = (np.array([r[k] for r in self.rows], float) for k in (0, 1))
        self.type = np.array([r[2] for r in self.rows])
        self.types = set(self.type)

    def way(self, i):
        if i not in self.ways:
            r = self.rows[i]
            w, lv = Way([(a / 100, b / 100) for a, b in unpack(r[5])]), np.array(unpack(r[6]), float)
            self.ways[i] = w, r[0] + w.f * (r[1] - r[0]), np.interp(w.f * 1000, lv[:, 0], lv[:, 1]) * 10
        return self.ways[i]

    def fit(self, i, rep):
        """How badly a report fits a flight (0: exactly there), or None."""
        w, t, fl = self.way(i)
        d = km(w.p, np.array([rep[:2]], float))
        near = d <= NEAR
        if not near.any():
            return None
        s = np.where(near, d / 15 + abs(t - rep[3]) / 300 + abs(fl - rep[2]) / 10, 1e9)
        j = int(s.argmin())
        return float(s[j]) if abs(t[j] - rep[3]) <= LATE and abs(fl[j] - rep[2]) <= OFF_FL else None

    def of(self, rep):
        """The flight that made a report, or None when it isn't clear."""
        up = (self.t0 < rep[3] + 300) & (self.t1 > rep[3] - 300)
        if rep[6]:                         # it gives its call sign
            no = ar.NAMES.get(rep[6][:3], "?") + rep[6][3:]
            fits = [i for i in self.by_no.get(no, ()) if up[i] and self.fit(i, rep) is not None]
            return fits[0] if len(fits) == 1 else None
        if rep[5] not in self.types:
            return None
        fits = sorted((s, i) for i in np.nonzero(up & (self.type == rep[5]))[0] if (s := self.fit(int(i), rep)) is not None)
        if not fits or fits[0][0] > SURE or len(fits) > 1 and fits[1][0] - fits[0][0] < CLEAR:
            return None
        return int(fits[0][1])


# ---- the score ----

def table():
    """What pilots said (row: smooth, light, moderate, severe) by what the forecast showed (column)."""
    return [[0] * 4 for _ in range(4)]


def score(day, ways=None, reps=None, maps=None):
    """One day's counts. ways: the flights of that day and the days before, or None for "point" alone."""
    reps, maps = reports(day) if reps is None else reps, maps or Maps.shown_on(day)
    out = {"day": day.strftime("%Y-%m-%d"), "reports": 0, "point": table()}
    for r in reps:
        v = maps.read(*r[:4], r[3])
        if v is not None:
            out["reports"] += 1
            out["point"][r[4]][grade(v)] += 1
    if ways is None:
        return out
    fl, seen, lines = Flights(ways, day.timestamp()), set(), {}
    out.update({"tied": 0, "here": table(), "route": table(), "straight": table(), "long_route": table(), "long_straight": table()})
    for r in reps:
        i = fl.of(r)
        if i is None:
            continue
        off, _, _, pair, _, path, _, old = fl.rows[i]
        a, b = ar.AIRPORTS.get(pair[:3]), ar.AIRPORTS.get(pair[3:])
        if not (old and old[0] and old[1] and a and b):
            continue                       # nothing earlier to draw it from
        if i not in lines:
            lines[i] = Way([(x / 100, y / 100) for x, y in unpack(old[3])]), Way((a[:2], b[:2]), straight=True)
        f = min(1.0, max(0.0, (r[3] - off) / (old[1] - old[0])))       # as far into the flight as the last one was by then
        got = [maps.read(*p, r[2], r[3], off) for p in (r[:2], *(w.at(f) for w in lines[i]))]
        if None in got:
            continue
        out["tied"] += 1
        seen.add(i)
        far = km(np.array(a[:2], float), np.array(b[:2], float)) >= 3000
        for name, v in zip(("here", "route", "straight"), got):
            out[name][r[4]][grade(v)] += 1
            if far and name != "here":
                out["long_" + name][r[4]][grade(v)] += 1
    out["flights"] = len(seen)
    return out


def run(path, work, now=None, one=score):
    """Score the days not in the file yet. A day's flights are only whole in WORK for the last two days read."""
    now, t0 = now or datetime.now(timezone.utc), time.time()
    try:
        with open(path, encoding="utf-8") as f:
            d = json.load(f)
    except (OSError, ValueError):
        d = {}
    days = {x["day"]: x for x in d.get("days", []) if x.get("code") == CODE}
    old = {x["day"]: x for x in d.get("days", [])}
    kept = ar.saved(work) or {"days": [], "ways": None}
    last = sorted(kept["days"])[-2:] if len(kept["days"]) > 2 else []
    if last and not ar.NAMES:
        ar.load()
    today, n = now.replace(hour=0, minute=0, second=0, microsecond=0), 0
    for k in range(1, DAYS + 1):
        day = today - timedelta(days=k)
        name, whole = day.strftime("%Y-%m-%d"), day.strftime("%Y.%m.%d") in last
        if k == 1 and not whole and kept["days"]:
            continue                       # its flights aren't in yet: tomorrow
        if name in days and ("flights" in days[name] or not whole):
            continue
        if time.time() - t0 > MINUTES * 60:
            print(f"  {name} and before: left for the next run")
            break
        t1 = time.time()
        try:
            got = one(day, kept["ways"] if whole else None)
        except Exception as e:
            print(f"::warning title=Accuracy {name}::{type(e).__name__} {e}", flush=True)
            continue
        if not got["reports"]:
            print(f"  {name}: nothing to score")
            continue
        days[name], n = {**got, "code": CODE}, n + 1
        write(path, {**old, **days})
        p = percent(got["point"])
        print(f"::notice title=Accuracy {name}::{got['reports']} reports: moderate found {p[0]}%, smooth as smooth {p[1]}%; "
              f"{got.get('tied', 0)} tied to {got.get('flights', 0)} flights; {time.time() - t1:.0f} s", flush=True)
    return n


def write(path, days):
    """One line a day, so the branch's history shows what was added and that nothing was changed after."""
    lines = ",\n".join(json.dumps(days[k], separators=(",", ":")) for k in sorted(days))
    with open(path + ".tmp", "w", encoding="utf-8") as f:
        f.write('{"about":"tools/accuracy.py","days":[\n' + lines + "\n]}\n")
    os.replace(path + ".tmp", path)


def percent(t):
    """(moderate or worse the forecast had as such, smooth it had as smooth), in %; None without reports."""
    rough, calm = [x for r in t[2:] for x in r], t[0]
    return (round(100 * sum(sum(r[2:]) for r in t[2:]) / sum(rough)) if sum(rough) else None, round(100 * calm[0] / sum(calm)) if sum(calm) else None)


def publish(out, text=None):
    """The days of the last month summed up for the page."""
    if text is None:
        repo = os.environ.get("GITHUB_REPOSITORY", "ryanlleung/WTD")
        text = g.http_get(f"https://raw.githubusercontent.com/{repo}/accuracy/accuracy.json", timeout=30).decode("utf-8")
    days = [x for x in json.loads(text)["days"] if x.get("code") == CODE]
    if not days:
        raise SystemExit("no day scored yet")
    newest = datetime.strptime(days[-1]["day"], "%Y-%m-%d")
    days = [x for x in days if (newest - datetime.strptime(x["day"], "%Y-%m-%d")).days < 30]
    doc = {"from": days[0]["day"], "to": days[-1]["day"], "days": len(days)}
    for k in ("reports", "tied", "flights"):
        doc[k] = sum(x.get(k, 0) for x in days)
    for k in ("point", "here", "route", "straight", "long_route", "long_straight"):
        doc[k] = np.sum([x[k] for x in days if k in x] or [table()], axis=0).tolist()
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, "index.json"), "w") as f:
        json.dump(doc, f, separators=(",", ":"))
    print(f"::notice title=Accuracy::{doc['days']} days to {doc['to']}, {doc['reports']} reports: moderate found {percent(doc['point'])[0]}%; on {doc['flights']} "
          f"flights, before takeoff: {percent(doc['route'])[0]}% on the last way flown, {percent(doc['straight'])[0]}% on the shortest path")


if __name__ == "__main__":
    if sys.argv[1:2] == ["score"]:
        run(*sys.argv[2:4])
    elif sys.argv[1:2] == ["publish"]:
        publish(sys.argv[2])
    else:
        raise SystemExit(__doc__)
