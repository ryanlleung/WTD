#!/usr/bin/env python3
"""How many flights and routes WTD knows with OpenSky and without it.

    OPENSKY_CLIENT_ID=... OPENSKY_CLIENT_SECRET=... WTD_SITE=https://... python tools/opensky_compare.py

Run by .github/workflows/opensky.yml when this file changes in a pull request. One whole day of every airline flight leaving some
large airports, as OpenSky lists them, against the site's own files of the same day (data/ways, from adsb.lol), and a sample of
paths from both. Prints counts and pairs of airports, publishes nothing. Uses most of an account's credits for the day.
"""
import json
import os
import random
import re
import sys
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import opensky as sky  # noqa: E402
import tracks as tr  # noqa: E402

FROM = "HKG SIN BKK NRT HND ICN TPE SYD LAX SFO ORD JFK EWR YYZ LHR FRA CDG IST DXB DOH JNB GRU".split()
WEEK = "HKG SYD EWR".split()               # these for six days: is a pair missing on one day there on another?
PATHS = 100
CARGO = set("ABW ABX AHK ATN BCS BOX CAO CKK CKS CLX CSS CYZ DAE DHK DHX FDX GEC GTI ICL KYE MPH NCA PAC SOO SQC TAY UPS".split())


def ocean(a, b):
    """windOcean in site/app.js: a gap there is filled by the winds and doesn't count."""
    from avoid import gc
    n, mid = 0, False
    for i in range(21):
        la, lo = gc(a, b, i / 20)
        y = 25 < la < 75 and (lo > 145 or lo < -120 or -75 < lo < -5)
        n += y
        mid = y if i == 10 else mid
    return mid and n >= 13


def judge(pts, a, b):
    """(can the page follow it, the share heard) of a path between two airports."""
    if not pts or tr.km(pts[0], a) > 150 or tr.km(pts[-1], b) > 150:
        return False, 0
    p = [a, *pts, b]
    d = [(tr.km(x, y), x, y) for x, y in zip(p, p[1:])]
    way = sum(x[0] for x in d)
    return max((x[0] for x in d if x[0] >= 400 and not ocean(x[1], x[2])), default=0) / way <= 0.65, sum(x[0] for x in d if x[0] < 400) / way


def main():
    site = os.environ["WTD_SITE"].rstrip("/")
    ap = json.load(open(os.path.join(HERE, "..", "site", "airports.json"), encoding="utf-8"))["airports"]
    at, icao, iata = {a[0]: (a[3], a[4]) for a in ap}, {a[0]: a[1] for a in ap}, {a[1]: a[0] for a in ap if a[1]}
    india = lambda c: icao.get(c, "")[:2] in ("VI", "VO", "VA", "VE")
    codes = json.loads(tr.http(site + "/data/flights/index.json")[1])["codes"]
    with ThreadPoolExecutor(32) as pool:
        files = list(pool.map(lambda i: tr.http(f"{site}/data/ways/{i}.json"), range(tr.BUCKETS)))
    ways = {}
    for status, text in files:
        ways.update(json.loads(text) if status == 200 else {})
    leaving = {}
    for pair, nos in ways.items():
        for no, rows in nos.items():
            for r in rows:
                leaving.setdefault(pair[:3], []).append((abs(r[0]), pair[3:], no, r))
    now = int(time.time())
    midnight = now // 86400 * 86400 - 2 * 86400           # the day before yesterday: both have all of it
    o = sky.OpenSky(tr.http)
    if not o.auth:
        raise SystemExit("OpenSky doesn't let us in.")
    n, pairs, sample, total = Counter(), {}, {"both": [], "only OpenSky": []}, Counter()
    for a in FROM:
        for back in range(6 if a in WEEK else 1):
            t0 = midnight - back * 86400
            rows = o.departures(icao[a], t0, t0 + 86399)
            if rows is None:
                print(f"{a} {tr.utc_day(t0)}: no answer")
                continue
            mine, used, day0 = [x for x in leaving.get(a, []) if t0 - 7200 <= x[0] < t0 + 93600], set(), back == 0
            for f in rows:
                m = re.match(r"^([A-Z]{3})0*([1-9]\d{0,3})?", sky.call(f))
                if not m or m[1] in CARGO or m[1] not in codes:
                    continue
                full, to = re.fullmatch(r"[A-Z]{3}\d{1,4}", sky.call(f)), iata.get(f.get("estArrivalAirport") or "")
                no = codes[m[1]] + m[2] if full and m[2] else None
                hit = next((x for x in mine if id(x[3]) not in used and (no and x[2] == no and abs(x[0] - f["firstSeen"]) < 3 * 3600 or
                                                                         not x[2] and x[1] == to and abs(x[0] - f["firstSeen"]) < 1200)), None)
                if hit:
                    used.add(id(hit[3]))
                if to and to != a and not india(to):
                    pairs.setdefault((a, to), [0, 0])[0] += 1
                if not day0 or to and india(to) or hit and india(hit[1]):
                    continue
                known, end = bool(to and to != a), hit[1] if hit else to
                if hit and known and hit[1] != to:
                    n["airports differ"] += 1
                if not hit and not known:
                    n["neither knows where it went"] += 1
                    continue
                band = "short" if tr.km(at[a], at[end]) < 3000 else "long"
                n[band, "both" if hit and known else "only adsb.lol" if hit else "only OpenSky"] += 1
                if band == "long" and known and (not hit or hit[1] == to and hit[3][3]):
                    sample["both" if hit else "only OpenSky"].append((a, end, f, hit and hit[3]))
            for x in mine:
                if t0 <= x[0] < t0 + 86400 and not india(x[1]):
                    pairs.setdefault((a, x[1]), [0, 0])[1] += 1
                    if day0 and id(x[3]) not in used and x[2]:
                        n["short" if tr.km(at[a], at[x[1]]) < 3000 else "long", "only adsb.lol"] += 1
    print("Flights whose two airports are known, day", tr.utc_day(midnight), "(without India and freight):")
    for k, v in sorted(n.items(), key=str):
        print("  ", k, v)
    for name, keep in (("only OpenSky", lambda v: v[0] and not v[1]), ("only adsb.lol", lambda v: v[1] and not v[0]), ("both", lambda v: v[0] and v[1])):
        got = {p: v for p, v in pairs.items() if keep(v)}
        far = sorted((p for p in got if tr.km(at[p[0]], at[p[1]]) >= 3000))
        print(f"Pairs of airports in {name}: {len(got)}, {len(far)} of them 3,000 km or more")
        if name != "both":
            on_site = [p for p in far if "".join(p) in ways]
            print(f"   ({len(on_site)} of those are on the site from another day)")
            print("   " + " ".join(f"{a}-{b}:{max(got[a, b])}{'*' if a + b in ways else ''}" for a, b in far))
    random.seed(4)
    for name, rows in sample.items():
        rows = random.sample(rows, min(PATHS // 2, len(rows)))
        with ThreadPoolExecutor(4) as pool:
            got = list(pool.map(lambda s: judge(tr.drop_jumps(o.path(s[2])), at[s[0]], at[s[1]]), rows))
        ours = [judge([(x / 100, y / 100) for x, y in tr.unline(s[3][3])], at[s[0]], at[s[1]]) if s[3] else (False, 0) for s in rows]
        mean = lambda v: sum(v) / max(1, len(v))
        print(f"Paths of {len(rows)} long flights in {name}: can be followed OpenSky {sum(g[0] for g in got)}, adsb.lol {sum(g[0] for g in ours)}; "
              f"share heard OpenSky {mean([g[1] for g in got]):.2f}, adsb.lol {mean([g[1] for g in ours]):.2f}; "
              f"OpenSky heard 10% more of the way in {sum(g[1] > q[1] + .1 for g, q in zip(got, ours))}, adsb.lol in {sum(q[1] > g[1] + .1 for g, q in zip(got, ours))}")


if __name__ == "__main__":
    main()
