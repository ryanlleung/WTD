#!/usr/bin/env python3
"""The paths every airline flight flew on the last days, ready before anyone looks one up: data/ways/<number>.json.

    python tools/all_routes.py read WORK        (days not read yet, oldest first; about 2 min and 3 GB of download a day)
    python tools/all_routes.py publish OUT WORK
    python tools/all_routes.py due WORK         (exit 0 when a day is missing)

Run once a day by .github/workflows/routes.yml, which keeps WORK in GitHub's cache; tools/refresh.py puts it on the site.
Source: adsb.lol's daily archive of every aircraft its receivers saw (ODbL 1.0; so is the result), read whole. It holds
all airlines' flights alike, so it says nothing about which ones anybody follows (those are sealed: tools/vault.py).

A flight counts when it uses an airline's callsign and both its airports are clear: seen low near one, or
that number's airport in Virtual Radar Server's list and the path lost within END_KM of it, or the one the airline flies to there (lost_end). The files are BUCKETS equal parts of
all pairs of airports (bucket), so a look-up is one small download whatever the airport: {"LHRJFK": {"BA117": [[takeoff (s; first
seen when it wasn't heard, then negative), landing (0: not heard), "B77W X-TEST", path, levels], ...]}}, newest first; path and levels are only kept for the newest KEEP
and for older ones that were heard better (best_heard). Under "" are the newest OTHERS flights, and again better heard ones, whose callsign isn't the number on the ticket (BAW31B): only good as others on the route. path is
encoded as Google's polylines are, in hundredths of a degree, and levels too, as pairs of (thousandths of the flight, flight level / 10).
"""
import calendar
import gzip
import io
import itertools
import json
import math
import os
import re
import sys
import tarfile
import time
from multiprocessing import Pool

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import flight_numbers as fn  # noqa: E402
import tracks as tr  # noqa: E402

try:
    from orjson import loads
except ImportError:
    loads = json.loads

CODE = 5                # raise it when what is kept changes: everything is read again
SHOWN = {4, CODE}       # what the site may still show until that is done (the rows look the same)
BUCKETS = tr.BUCKETS
DAYS = 7                # how long a flight is kept
LAST = 60               # and between airports with no path to follow since, the best one before that: many are flown once a week or less
BACK = 28               # days read when starting from nothing
KEEP = 3                # paths kept per number on a pair
OTHERS = 4              # and of flights whose number isn't known
UNHEARD_KM, FOLLOW, BETTER = 400, 0.75, 0.05     # a step this long wasn't heard (as in site/app.js); an older path is kept when this much more of it was
END_KM = 150            # a path lost further than this from an airport doesn't count as reaching it (fitsEnds in site/app.js)
LOW_FT, NEAR_KM, AT_KM = 6000, 25, 4     # seen this low (above the field) and near: that airport; under 1,500 ft and this near: surely
TOL_KM = 1.5            # how far the kept path may be off the one flown
STEP_KM = 250           # and a point at least this often, or the page takes it for a stretch nobody saw (400 km)
GAP_S = 9 * 3600        # out of sight for longer: another flight
CALL = re.compile(r"^([A-Z]{3})(?:0*([1-9]\d{0,3})|\d[A-Z0-9]{0,4})$")
AIRPORTS, GRID, NAMES, LISTED, FLIES, QUIET = {}, {}, {}, {}, {}, {}
LOST_FT, LOST_SLOPE, LOST_TURN, LOST_CLEAR = 6000, 200, 60, 2     # lost_end: height above the field allowed (ft, and ft for each km from it), degrees off, times nearer than the next


def load(numbers=None):
    """The airports, and what each airline's numbers fly (from tools/flight_numbers.py's source)."""
    with open(os.path.join(HERE, "..", "site", "airports.json"), encoding="utf-8") as f:
        doc = json.load(f)
    rows = doc["airports"]
    QUIET.update(dict.fromkeys(doc.get("quiet", "").split(), 1))
    with open(os.path.join(HERE, "..", "site", "apinfo.json"), encoding="utf-8") as f:
        info = json.load(f)["airports"]
    for code, _, _, lat, lon, *_ in rows:
        AIRPORTS[code] = (lat, lon, (info.get(code) or [0])[0] or 0)
        GRID.setdefault((math.floor(lat), math.floor(lon)), []).append(code)
    files = numbers if numbers is not None else fn.by_pair(*fn.read_tar(fn.g.http_get(fn.SOURCE)), fn.airport_info.by_icao(doc))
    for f in files.values():
        NAMES.update({al: v[0] for al, v in f["airlines"].items()})
        for a, to in f["from"].items():
            for b, text in to.items():
                for part in text.split("|"):
                    for n in part[3:].split(","):
                        LISTED.setdefault(part[:3] + n, []).append((a, b))
                        if a in AIRPORTS and b in AIRPORTS:
                            FLIES.setdefault((part[:3], a, 0), set()).add(b)
                            FLIES.setdefault((part[:3], b, 1), set()).add(a)


def share(*tables):
    """Give a worker process the tables load() filled: newer Pythons start workers without them."""
    for mine, given in zip((AIRPORTS, GRID, NAMES, LISTED, FLIES, QUIET), tables):
        mine.update(given)


def polyline(rows):
    """Pairs of whole numbers as text, each as the step from the one before (Google's encoded polyline)."""
    out, last = [], (0, 0)
    for r in rows:
        for v, w in zip(r, last):
            d = v - w
            d = ~(d << 1) if d < 0 else d << 1
            while d >= 32:
                out.append(chr((32 | d & 31) + 63))
                d >>= 5
            out.append(chr(d + 63))
        last = r
    return "".join(out)


def thin(rows):
    """[[time, lat, lon, ft]] -> the few of them that keep the path within TOL_KM, and no further apart than STEP_KM."""
    pts, off = [], 0
    for i, r in enumerate(rows):           # longitudes carried on past 180 degrees; x, y in km, good enough between near points
        if i:
            d = r[2] - rows[i - 1][2]
            off += -360 if d > 180 else 360 if d < -180 else 0
        pts.append((r[1], r[2] + off))
    keep, todo = {0, len(pts) - 1}, [(0, len(pts) - 1)]
    while todo:
        a, b = todo.pop()
        if b - a < 2:
            continue
        (la, lo), (lb, lp) = pts[a], pts[b]
        k = math.cos(math.radians((la + lb) / 2)) * 111.3
        dx, dy = (lp - lo) * k, (lb - la) * 110.6
        sq, far, at = dx * dx + dy * dy or 1, -1, 0
        for i in range(a + 1, b):
            x, y = (pts[i][1] - lo) * k, (pts[i][0] - la) * 110.6
            t = max(0, min(1, (x * dx + y * dy) / sq))
            e = (x - t * dx) ** 2 + (y - t * dy) ** 2
            if e > far:
                far, at = e, i
        if far > TOL_KM ** 2 or sq > STEP_KM ** 2:
            if far <= TOL_KM ** 2:         # straight, only long: near the middle
                at = min(range(a + 1, b), key=lambda i: abs(pts[i][0] - (la + lb) / 2) + abs(pts[i][1] - (lo + lp) / 2))
            keep.add(at)
            todo += [(a, at), (at, b)]
    return [rows[i] for i in sorted(keep)]


def levels(rows):
    """[(thousandths of the flight, flight level / 10)]: each change of 1,000 ft or more that lasts, as cut_trace in tracks.py."""
    t0, span, out = rows[0][0], max(1.0, rows[-1][0] - rows[0][0]), []
    for r in rows:
        f, fl = round((r[0] - t0) / span * 1000), round(r[3] / 1000)
        if not out or (f - out[-1][0] >= 10 and fl != out[-1][1]) or f - out[-1][0] >= 50:
            out.append((f, fl))
    return out


def near(lat, lon, ft, known=()):
    """The airport an aircraft this low is at, or None: right at one, that one; else one this number is known to use, then the
    nearest that airlines fly to. An air base beside a city's airport used to get its flights (Belgrade, Rio, El Paso)."""
    best = None
    for a, b in itertools.product((-1, 0, 1), (-1, 0, 1)):
        for c in GRID.get((math.floor(lat) + a, math.floor(lon) + b), ()):
            la, lo, elev = AIRPORTS[c]
            d = tr.km((lat, lon), (la, lo))
            if d < NEAR_KM and ft - elev < LOW_FT:
                rank = (0 if d < AT_KM and ft - elev < 1500 else 1 if c in known else 2) + 3 * (c in QUIET), d, c
                best = min(best or rank, rank)
    return best and best[2]


def split(trace, at):
    """An aircraft's day as flights: [[callsign, rows [time, lat, lon, ft]]]. A new one starts after the ground, with another callsign, or after
    a long silence that began low."""
    legs, cur, call, down = [], [], None, False
    for r in trace:
        if r[1] is None:
            continue
        t, ft = at + r[0], r[3]
        said = (r[8].get("flight") or "").strip() if len(r) > 8 and r[8] else ""
        if ft == "ground":
            down = True
            continue
        if not isinstance(ft, (int, float)):
            continue
        silent = cur and t - cur[-1][0] > 1200
        if cur and (down or (said and call and said != call) or t - cur[-1][0] > GAP_S or silent and min(cur[-1][3], ft) < 10000):
            legs.append([call, cur])
            cur, call = [], None
        down = False
        call = said or call
        if not cur or t - cur[-1][0] >= 8 or len(cur) < 3:
            cur.append([t, r[1], r[2], ft])
    if cur:
        legs.append([call, cur])
    return legs


def lost_end(airline, known, rows, start):
    """The airport at the end of a flight that the receivers lost, from where the airline flies from the end that is known (start:
    it is the takeoff that wasn't heard): the one the aircraft was coming down to, if no other is nearly as near. Tried on 20,000
    flights cut off at random (27 Dec 2026): right for 96% of those it names. Many callsigns aren't on any list (IndiGo's have letters)."""
    if start:                              # the same, flown backwards
        rows = rows[::-1]
    at, before = rows[-1], next((r for r in reversed(rows) if tr.km(r[1:3], rows[-1][1:3]) > 10), None)
    if not before or max(r[3] for r in rows) - at[3] < 3000:
        return None
    near = sorted((tr.km(at[1:3], AIRPORTS[c][:2]), c) for c in FLIES.get((airline, known, int(start)), ()) if abs(AIRPORTS[c][0] - at[1]) < 2)
    if not near or near[0][0] > END_KM or len(near) > 1 and near[1][0] < LOST_CLEAR * near[0][0]:
        return None
    d, c = near[0]
    off = abs((tr.bearing(at[1:3], AIRPORTS[c][:2]) - tr.bearing(before[1:3], at[1:3]) + 180) % 360 - 180)
    return c if at[3] - AIRPORTS[c][2] < LOST_FT + LOST_SLOPE * d and off < LOST_TURN else None


def flight(call, rows, what):
    """(pair, number, [takeoff, landing, aircraft, path, levels]) of one flight, or None."""
    m = CALL.match(call or "")
    if not m or m[1] not in NAMES or len(rows) < 20 or max(r[3] for r in rows) < 5000:
        return None
    listed = LISTED.get(m[1] + (m[2] or "?"), ())
    a, b = near(*rows[0][1:], {p for p, _ in listed}), near(*rows[-1][1:], {q for _, q in listed})
    first, last = a, b
    if not (a and b):                      # where the receivers lost it: the airports of this number, if one fits both ends
        fits = []
        for p, q in listed:
            if p in AIRPORTS and q in AIRPORTS and (not a or a == p) and (not b or b == q):
                d, e = tr.km(rows[0][1:3], AIRPORTS[p][:2]), tr.km(rows[-1][1:3], AIRPORTS[q][:2])
                if d < END_KM and e < END_KM:
                    fits.append((d + e, p, q))
        if fits:
            _, a, b = min(fits)
        elif a or b:
            a, b = a or lost_end(m[1], b, rows, True), b or lost_end(m[1], a, rows, False)
        if not (a and b):
            return None
    if a == b:
        return None
    pts = [(round(p * 100), round(q * 100)) for p, q in tr.drop_jumps([(r[1], r[2]) for r in thin(rows)])]
    if len(pts) < 2:
        return None
    return a + b, NAMES[m[1]] + m[2] if m[2] else "", [round(rows[0][0]) if first else 0, round(rows[-1][0]) if last else 0, what, polyline(pts), polyline(levels(rows)), round(rows[0][0])]


def aircraft(job):
    """One aircraft's day: (its flights, the piece still in the air when the day ended). raw: the archive's file; before: the piece the day
    before ended with."""
    raw, before, midnight = job
    try:
        j = loads(gzip.decompress(raw) if raw[:2] == b"\x1f\x8b" else raw)
    except Exception:
        return [], None
    legs, hexa = split(j.get("trace", []), float(j.get("timestamp") or 0)), j.get("icao")
    if before and legs and legs[0][1][0][0] - before[1][-1][0] < GAP_S and (not before[0] or not legs[0][0] or before[0] == legs[0][0]) \
            and (legs[0][1][0][0] - before[1][-1][0] < 1200 or min(legs[0][1][0][3], before[1][-1][3]) >= 10000):
        legs[0] = [legs[0][0] or before[0], before[1] + legs[0][1]]
    what, tail = " ".join(str(x) for x in (j.get("t"), j.get("r")) if x), None
    if legs and CALL.match(legs[-1][0] or "") and not near(*legs[-1][1][-1][1:]) and midnight - legs[-1][1][-1][0] < GAP_S:
        tail = hexa, [legs[-1][0], thin(legs[-1][1])]    # maybe still flying: the next day will tell
    out = [f for f in (flight(c, rows, what) for c, rows in legs) if f]
    return out, tail


def files_of(day):
    """The archive's trace files of one day, one after the other, as they come down."""
    urls = tr.archive_parts(day)
    if not urls:
        raise LookupError("not published")
    with tarfile.open(fileobj=io.BufferedReader(tr.Chain(urls, time.time() + 1500), 1 << 22), mode="r|*") as tar:
        for m in tar:
            if m.isfile() and "trace_full" in m.name:
                yield os.path.basename(m.name)[11:-5], tar.extractfile(m).read()


def read_day(day, before, source=files_of):
    """(flights, tails) of one UTC day. before: {aircraft: piece} from the day before."""
    midnight, flights, tails, it = calendar.timegm(time.strptime(day, "%Y.%m.%d")) + 86400, [], {}, iter(source(day))
    with Pool(initializer=share, initargs=(AIRPORTS, GRID, NAMES, LISTED, FLIES, QUIET)) as pool:                   # in batches: the download is quicker than the reading
        while batch := list(itertools.islice(it, 4000)):
            for got, tail in pool.imap_unordered(aircraft, [(raw, before.get(h), midnight) for h, raw in batch], chunksize=40):
                flights += got
                if tail:
                    tails[tail[0]] = tail[1]
    return flights, tails


def heard(row):
    """How well receivers heard a row's path: its steps under UNHEARD_KM as a share of the way, and 1 more when no gap is over FOLLOW of
    it, so that the page follows it (trackCover, trackOk in site/app.js)."""
    p = [(a / 100, b / 100) for a, b in tr.unline(row[3])]
    d = [tr.km(a, b) for a, b in zip(p, p[1:])]
    way, gap = sum(d) or 1, max((x for x in d if x >= UNHEARD_KM), default=0)
    return sum(x for x in d if x < UNHEARD_KM) / way + (gap / way <= FOLLOW)


def best_heard(rows, n):
    """Which of a number's rows (newest first) keep their path: the newest n, and each older one heard better than all after it. Some
    days hardly anything of a long flight is heard, so with the newest alone a route came and went from day to day."""
    keep, top = set(range(min(n, len(rows)))), None
    for i in range(n, len(rows)):
        if not rows[i][3]:
            continue
        if top is None:
            top = max((heard(r) for r in rows[:n] if r[3]), default=0)
        if top > 2 - BETTER:
            break
        h = heard(rows[i])
        if h > top + BETTER:
            keep.add(i)
            top = h
    return keep


def merge(ways, flights, now):
    """Add a day's flights: {pair: {number: rows}}, newest first, with the paths best_heard names, none older than DAYS but for LAST's."""
    for pair, no, row in flights:
        ways.setdefault(pair, {}).setdefault(no, []).append(row)
    recent, last = now - (DAYS + 1) * 86400, now - LAST * 86400
    for pair in list(ways):
        old = [(no, r) for no, rows in ways[pair].items() for r in rows if last < r[5] <= recent and r[3]]
        for no, rows in list(ways[pair].items()):
            best = {}
            for r in sorted(rows, key=lambda r: (r[5], -len(r[3]))):
                if r[5] > recent and (not no or not any(abs(r[5] - k) < 3600 for k in best)):   # the same flight once
                    best[r[5]] = r
            rows = [best[k] for k in sorted(best, reverse=True)]
            keep = best_heard(rows, KEEP if no else OTHERS)
            if not no:
                rows = [r for i, r in enumerate(rows) if i in keep]
            else:
                for i, r in enumerate(rows):
                    if i not in keep:
                        r[3] = r[4] = ""
            if rows:
                ways[pair][no] = rows
            else:
                del ways[pair][no]
        # an old path of the same way lies a mean 13 km off the one flown under 1,000 km, the shortest path 35, the way back 46 (30 Dec 2026)
        if old and not any(r[3] and heard(r) > 1 for rows in ways[pair].values() for r in rows):
            no, r = max(old, key=lambda x: (round(heard(x[1]), 1), x[1][5]))
            if heard(r) > 1:
                ways[pair].setdefault(no, []).append(r)
        if not ways[pair]:
            del ways[pair]
    return ways


def followable(ways):
    """The pairs of airports with a path the page follows, for tools/coverage.py: of flights without a number only the newest stay, so once a
    day is in, nothing else says that there was a path before it."""
    return [p for p, nos in ways.items() if any(r[3] and heard(r) >= 1 for rows in nos.values() for r in rows)]


def dump(path, doc):
    with gzip.open(path + ".tmp", "wt", encoding="utf-8", compresslevel=6) as f:
        json.dump(doc, f, separators=(",", ":"))
    os.replace(path + ".tmp", path)


def saved(work, codes=(CODE,)):
    try:
        with gzip.open(os.path.join(work, "ways.json.gz"), "rt", encoding="utf-8") as f:
            d = json.load(f)
        return d if d.get("code") in codes else None
    except (OSError, ValueError):
        return None


def read(work, now=None, source=files_of, minutes=60, numbers=None, least=10000):
    """Read the days of the last BACK that aren't in yet, and save after each. How many were read."""
    now, t0, n = now or time.time(), time.time(), 0
    d = saved(work) or {"code": CODE, "days": [], "ways": {}, "tails": {}, "tails_of": ""}
    days = [tr.utc_day(now - k * 86400) for k in range(BACK, 0, -1)]
    todo = [x for x in days if x not in d["days"] and x > max(d["days"], default="")]
    if todo:
        load(numbers)
    os.makedirs(work, exist_ok=True)
    for day in todo:
        if time.time() - t0 > minutes * 60:
            print(f"  {day}: left for the next run")
            break
        t1, yesterday = time.time(), tr.utc_day(calendar.timegm(time.strptime(day, "%Y.%m.%d")) - 86400)
        try:
            flights, tails = read_day(day, d["tails"] if d["tails_of"] == yesterday else {}, source)
            if len(flights) < least:
                raise ValueError(f"only {len(flights)} flights: something is wrong")
        except Exception as e:             # not out yet, or the download broke off: a later run reads it
            print(f"  {day}: {type(e).__name__} {e}")
            if isinstance(e, ValueError):
                raise
            if day != todo[-1] and isinstance(e, LookupError):
                continue                   # a day the archive doesn't have
            break
        d["had"] = followable(d["ways"])
        d.update(days=[x for x in d["days"] if x >= days[-DAYS]] + [day], ways=merge(d["ways"], flights, now), tails=tails, tails_of=day)
        dump(os.path.join(work, "ways.json.gz"), d)
        n += 1
        print(f"::notice title=Routes {day}::{len(flights)} flights in {time.time() - t1:.0f} s; {len(d['ways'])} pairs of airports kept", flush=True)
    return n


def due(work, now=None):
    """Is a day missing that should be out by now? The archive of a day comes out in the first hours of the next."""
    d, now = saved(work), now or time.time()
    return not d or tr.utc_day(now - 86400) not in d["days"] and now % 86400 > 3 * 3600


def publish(out, work):
    d = saved(work, SHOWN)
    if not d:
        raise SystemExit("no routes read yet")
    os.makedirs(out, exist_ok=True)
    parts = [{} for _ in range(BUCKETS)]
    for pair, nos in d["ways"].items():
        parts[tr.bucket(pair)][pair] = {no: [[r[0] or -r[5], *r[1:5]] for r in rows] for no, rows in nos.items()}
    size = big = 0
    for i, p in enumerate(parts):
        text = json.dumps(p, separators=(",", ":"))
        with open(os.path.join(out, f"{i}.json"), "w") as f:
            f.write(text)
        size, big = size + len(text), max(big, len(text))
    types = {}                             # the aircraft each number was flown with
    for rows in d["ways"].values():
        for no, r in rows.items():
            types.setdefault(no, set()).update((x[2] or "?").split(" ")[0] for x in r)
    nos = {}                               # which way each number really flew, for the search: no<first character>.json, {"BA": "117LHRJFK,118JFKLHR"}
    for pair, rows in d["ways"].items():
        for no, r in rows.items():
            if no and not fn.freight_number(no, types[no]):
                nos.setdefault("no" + no[0], {}).setdefault(no[:2], []).append((int(no[2:]), -r[0][5], pair))
    for name, airlines in nos.items():
        with open(os.path.join(out, name + ".json"), "w") as f:
            json.dump({al: ",".join(f"{n}{pair}" for n, _, pair in sorted(rows)) for al, rows in sorted(airlines.items())}, f, separators=(",", ":"))
    tenths = []                            # which pairs have a path to follow, and how many tenths of it were heard: nearTracks in site/app.js
    for pair, rows in sorted(d["ways"].items()):
        best = 0
        for r in sorted((r for rs in rows.values() for r in rs if r[3]), key=lambda r: -len(r[3])):
            best = max(best, heard(r))
            if best > 1.8:
                break
        if best > 1:
            tenths.append(pair + str(min(9, int((best - 1) * 10))))
    with open(os.path.join(out, "pairs.json"), "w") as f:
        json.dump("".join(tenths), f)
    with open(os.path.join(out, "index.json"), "w") as f:
        json.dump({"code": CODE, "days": d["days"], "source": "adsb.lol daily archive (ODbL 1.0)"}, f)
    print(f"::notice title=Routes::{len(d['ways'])} pairs of airports to {max(d['days'])}, {size / 1e6:.0f} MB, largest file {big / 1024:.0f} KB")


if __name__ == "__main__":
    if sys.argv[1:2] == ["read"]:
        read(sys.argv[2])
    elif sys.argv[1:2] == ["due"]:
        sys.exit(0 if due(sys.argv[2]) else 1)
    elif sys.argv[1:2] == ["publish"]:
        publish(*sys.argv[2:4])
    else:
        raise SystemExit(__doc__)
