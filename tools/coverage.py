"""How many passengers WTD has their route for, and which airports are drawn in detail.

    python tools/coverage.py check WORK     (WORK: tools/all_routes.py's; exit 1 when a share is under GOAL)
    python tools/coverage.py pick WORK      (writes tools/airport_list.txt; run by hand, then read what the new airports need: README)

Counted in seats, on two lists of flights, as each misses something: "heard", all airline flights receivers heard in the
last week, by the aircraft flown (hardly any in China and India), and "listed", all numbers on the worldwide list, alike
(it has airlines that are gone). Shares of passengers with
  map     both airports drawn in detail (site/ground/), heard and listed
  ways    takeoff and landing ways really flown at both airports (site/flown/), heard
  route   a way between them from real flights of the days before (of their number, their airports or airports nearby),
          or over the northern oceans from the winds: the flights of the newest day, as somebody looking the evening before had it
"map" and "route" must be GOAL or more. "ways" can't be where nobody receives aircraft low down; the page draws those dashed, as a guess.
Run once a day by .github/workflows/routes.yml, so new airports and routes show up here and not first to a user.
"""
import collections
import functools
import glob
import json
import math
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SITE = os.path.join(HERE, "..", "site")
sys.path.insert(0, HERE)
import all_routes as ar  # noqa: E402
import flight_numbers as fn  # noqa: E402
import tracks as tr  # noqa: E402

GOAL = 0.99
BARE = {"PXH", "WTK"}   # nothing round them on the world map to draw
MOST = 2900             # airports in detail: more would pass the 20,000 files Cloudflare's free plan allows (host/)
SEATS = {t: n for n, ts in {500: "A388", 370: "B744 B748", 350: "B77W B773 A35K", 300: "B772 B77L A359 B78X A343 A346", 285: "A333 A339 B789", 245: "A332 A338 B788 B764 MD11",
                            230: "B763 B762 A306 A310 B753", 200: "A21N A321 B39M B752", 178: "B738 B38M B739 A20N A320 C919", 145: "A319 A19N B737 B37M B734 B733 BCS3 MD82 MD83 MD88 MD90",
                            115: "A318 B735 B736 B712 BCS1 E195 E295 T154", 95: "E190 E290 SU95 AJ27 F100 RJ85 B463", 75: "E170 E75L E75S CRJ9 CRJX CRJ7 DH8D AT76 AT75 AT72 AT73 F70 AN24",
                            50: "CRJ2 CRJ1 E145 E45X E135 AT45 AT46 AT43 DH8A DH8B DH8C F50", 30: "SF34 JS41 E120 D328 SH36", 15: "B190 JS32 SW4 DHC6 DH3T C408 L410", 8: "C208 PC12 BE99 C402 P212"}.items() for t in ts.split()}
LONG_KM, LEAST_KM, NEAR_KM, SOON_KM = 4000, 300, 100, 600      # nearTracks in site/app.js


def airports():
    with open(os.path.join(SITE, "airports.json"), encoding="utf-8") as f:
        doc = json.load(f)
    return {a[0]: (a[3], a[4]) for a in doc["airports"]}, set(doc["quiet"].split())


AT, QUIET = airports()


def seats(row):
    return SEATS.get((row[2] or "").split(" ")[0], 0)


def heard(ways):
    """Passengers by (from, to), of airlines' flights of the last week."""
    n, week = collections.Counter(), max(r[5] for nos in ways.values() for rows in nos.values() for r in rows) - 7 * 86400
    for pair, nos in ways.items():
        for no, rows in nos.items():
            if not (no and fn.freight_number(no, {(r[2] or "?").split(" ")[0] for r in rows})):
                n[pair[:3], pair[3:]] += sum(seats(r) for r in rows if r[5] > week)
    return +n


def listed(files):
    """Flight numbers by (from, to)."""
    n = collections.Counter()
    for f in files.values():
        for a, to in f["from"].items():
            for b, text in to.items():
                if a not in QUIET and b not in QUIET:
                    n[a, b] += text.count(",") + text.count("|") + 1
    return n


def share(flights, good):
    return sum(n for (a, b), n in flights.items() if good(a, b)) / (sum(flights.values()) or 1)


def along(a, b, f):
    """The place a share f of the way from a to b, (lat, lon), on the shortest path."""
    p, q = ([math.cos(math.radians(x[0])) * math.cos(math.radians(x[1])), math.cos(math.radians(x[0])) * math.sin(math.radians(x[1])), math.sin(math.radians(x[0]))] for x in (a, b))
    w = math.acos(max(-1, min(1, sum(i * j for i, j in zip(p, q)))))
    if w < 1e-9:
        return a
    k, m = math.sin((1 - f) * w) / math.sin(w), math.sin(f * w) / math.sin(w)
    x, y, z = (k * i + m * j for i, j in zip(p, q))
    return math.degrees(math.atan2(z, math.hypot(x, y))), math.degrees(math.atan2(y, x))


def ocean(a, b):
    """windOcean in site/app.js: most of the way from a to b is over the northern oceans, where the winds give the route."""
    on = [25 < y < 75 and (x > 145 or x < -120 or -75 < x < -5) for y, x in (along(a, b, i / 20) for i in range(21))]
    return on[10] and sum(on) >= 13


def followed(path, a, b):
    """trackOk and fitsEnds in site/app.js: no gap over FOLLOW of the way, but for the oceans, and it reaches both airports."""
    p = [(x / 100, y / 100) for x, y in tr.unline(path)]
    d = [tr.km(x, y) for x, y in zip(p, p[1:])]
    if not d or tr.km(p[0], AT[a]) > ar.END_KM or tr.km(p[-1], AT[b]) > ar.END_KM:
        return False
    big = max((x for x, u, v in zip(d, p, p[1:]) if x >= ar.UNHEARD_KM and not ocean(u, v)), default=0)
    return big <= ar.FOLLOW * sum(d)


def routes(ways, had=()):
    """({(from, to): passengers} of the newest day, those with a route from the days before). had: followable() in all_routes.py, before that day."""
    newest = max(r[5] for nos in ways.values() for rows in nos.values() for r in rows)
    since = newest - newest % 86400
    since -= 86400 * (newest - since < 43200)      # a day hardly begun
    now, before = collections.Counter(), {(p[:3], p[3:]) for p in had}
    for pair, nos in ways.items():
        a, b = pair[:3], pair[3:]
        for no, rows in nos.items():
            if not (no and fn.freight_number(no, {(r[2] or "?").split(" ")[0] for r in rows})):
                now[a, b] += sum(seats(r) for r in rows if r[5] >= since)
        if any(r[5] < since and r[3] and followed(r[3], a, b) for rows in nos.values() for r in rows):
            before.add((a, b))
    ends = {x for p in before for x in p}

    @functools.lru_cache(None)
    def near(c, km):
        return [e for e in ends if tr.km(AT[c], AT[e]) <= km]

    def there(a, b):
        way = tr.km(AT[a], AT[b])
        if (a, b) in before or ocean(AT[a], AT[b]):
            return True
        far = NEAR_KM if way < LONG_KM else SOON_KM
        return way >= LEAST_KM and any((x, y) in before and tr.km(AT[a], AT[x]) + tr.km(AT[b], AT[y]) < way / 4 for x in near(a, far) for y in near(b, far))
    now = +now
    return now, {p for p in now if there(*p)}


def flown():
    """The airports with ways really flown for takeoff, and for landing."""
    out, land = set(), set()
    for p in glob.glob(os.path.join(SITE, "flown", "*.json")):
        with open(p) as f:
            for c, d in json.load(f).items():
                out |= {c} if d.get("out") else set()
                land |= {c} if d.get("in") else set()
    return out, land


def lists(work):
    d = ar.saved(work, ar.SHOWN)
    if not d:
        raise SystemExit("no routes read yet")
    with open(os.path.join(SITE, "airports.json"), encoding="utf-8") as f:
        iata = fn.airport_info.by_icao(json.load(f))
    return d, heard(d["ways"]), listed(fn.by_pair(*fn.read_tar(fn.g.http_get(fn.SOURCE)), iata))


def worst(flights, good, by_airport=True):
    """What costs most: the airports, or pairs of them, with the share lost by each."""
    n, all_ = collections.Counter(), sum(flights.values()) or 1
    for (a, b), v in flights.items():
        for x in ([x for x in (a, b) if not good(x)] if by_airport else [] if good(a, b) else [f"{a}-{b}"]):
            n[x] += v
    return " ".join(f"{x} {100 * v / all_:.2f}" for x, v in n.most_common(12))


def check(work):
    d, by_ear, by_list = lists(work)
    drawn = {f[:-3] for f in os.listdir(os.path.join(SITE, "ground"))}
    out, land = flown()
    today, have = routes(d["ways"], d.get("had", ()))
    good = lambda a, b: (a, b) in have
    got = {"map, heard": share(by_ear, lambda a, b: a in drawn and b in drawn), "map, listed": share(by_list, lambda a, b: a in drawn and b in drawn),
           "route": share(today, good), "ways": share(by_ear, lambda a, b: a in out and b in land)}
    print("::notice title=Passengers covered::" + ", ".join(f"{k} {100 * v:.2f}%" for k, v in got.items()))
    print("maps missing, heard:", worst(by_ear, drawn.__contains__), "\nmaps missing, listed:", worst(by_list, drawn.__contains__),
          "\nroutes missing:", worst(today, good, False), "\nways missing:", worst(by_ear, (out & land).__contains__))
    low = [f"{k} {100 * v:.2f}%" for k, v in got.items() if k != "ways" and v < GOAL]
    if "had" not in d and low == [x for x in low if x.startswith("route")]:
        print("the routes there were before the newest day weren't kept yet: counted too low, so not judged until the next day is read")
        return 0
    if low:
        print(f"::error title=Under {100 * GOAL:.0f}% of passengers::{', '.join(low)}: see tools/coverage.py")
    return 1 if low else 0


def pick(work):
    """The airports in detail now, and then those most passengers use, up to MOST."""
    _, by_ear, by_list = lists(work)
    with open(os.path.join(SITE, "rwgeo.json"), encoding="utf-8") as f:
        placed = json.load(f)["origin"]
    use = collections.Counter()
    for n in (by_ear, by_list):
        for p, v in n.items():
            for c in p:
                use[c] += v / sum(n.values())
    path = os.path.join(HERE, "airport_list.txt")
    with open(path) as f:
        want = set(f.read().split())
    want |= set([c for c, _ in use.most_common() if c in placed and c not in want | BARE][:max(0, MOST - len(want))])
    want = sorted(want)
    with open(path, "w") as f:
        f.write("\n".join(" ".join(want[i:i + 30]) for i in range(0, len(want), 30)) + "\n")
    print(len(want), "airports:", ", ".join(f"{100 * share(n, lambda a, b: a in want and b in want):.2f}% {k}" for k, n in (("heard", by_ear), ("listed", by_list))))


if __name__ == "__main__":
    if sys.argv[1:2] == ["check"]:
        sys.exit(check(sys.argv[2]))
    elif sys.argv[1:2] == ["pick"]:
        pick(sys.argv[2])
    else:
        raise SystemExit(__doc__)
