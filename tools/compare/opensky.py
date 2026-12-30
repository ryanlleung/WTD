#!/usr/bin/env python3
"""What only the OpenSky Network hears, against adsb.lol's archive, on the same airline flights of one day.

    OPENSKY_CLIENT_ID=... OPENSKY_CLIENT_SECRET=... python tools/compare/opensky.py 2026-12-27

Every airline departure of the day from the airports below, as both saw it. These are public airports picked for their spread
over the world; the flights WTD follows are never read here, and only counts are printed, no flight, aircraft or time."""
import calendar
import collections
import json
import os
import random
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
import tracks as tr  # noqa: E402

SITE = "https://ryanlleung.github.io/WTD/"
AIRPORTS = {"Europe": ["EDDF", "LEMD"], "North America": ["KATL", "KSEA"], "East Asia": ["RJTT", "VHHH", "ZSPD"],
            "South-east Asia": ["WSSS", "WIII"], "India": ["VIDP", "VABB"], "Middle East": ["OMDB", "OTHH"],
            "Africa": ["FAOR", "HKJK"], "South America": ["SBGR"], "Australia": ["YSSY"]}
CALL = re.compile(r"^[A-Z]{3}\d[A-Z0-9]{0,4}$")
SAMPLE = {"under 3,000 km": 20, "3,000 to 7,000 km": 20, "over 7,000 km": 20}   # paths asked of OpenSky, whose allowance the site shares
UNHEARD = 1800          # no position for half an hour (some 400 km): a stretch nobody heard


def size(km):
    return "under 3,000 km" if km < 3000 else "3,000 to 7,000 km" if km <= 7000 else "over 7,000 km"


def unheard(times, a, b):
    """The share of the time from a to b that lies in gaps longer than UNHEARD."""
    t = [a, *sorted(x for x in times if a <= x <= b), b]
    return sum(q - p for p, q in zip(t, t[1:]) if q - p > UNHEARD) / max(1, b - a)


def ways(day0):
    """adsb.lol's flights as the site has them: {departure ICAO: [(takeoff, registration)]}, takeoffs of the day only."""
    codes = {r[0]: r[1] for r in json.load(open(os.path.join(HERE, "..", "..", "site", "airports.json"), encoding="utf-8"))["airports"]}
    out, bad = collections.defaultdict(list), []

    def one(k):
        status, text = tr.http(f"{SITE}data/ways/{k}.json", timeout=60)
        if status != 200:
            bad.append(k)
            return
        for pair, numbers in json.loads(text).items():
            for rows in numbers.values():
                for r in rows:
                    if day0 - 3600 <= abs(r[0]) < day0 + 90000:
                        out[codes.get(pair[:3])].append((abs(r[0]), (r[2] or " ").split(" ")[-1]))
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(one, range(2048)))
    print("route files not read:", len(bad))
    return out


def main():
    day = sys.argv[1]
    d0 = calendar.timegm(time.strptime(day, "%Y-%m-%d"))
    token = tr.get_token(os.environ["OPENSKY_CLIENT_ID"], os.environ["OPENSKY_CLIENT_SECRET"])
    if not token:
        return 1
    auth = {"Authorization": "Bearer " + token}
    where = {r[1]: (r[3], r[4]) for r in json.load(open(os.path.join(HERE, "..", "..", "site", "airports.json"), encoding="utf-8"))["airports"]}
    flights, answered = [], set()
    for region, icaos in AIRPORTS.items():
        for icao in icaos:
            status, text = tr.departures(icao, d0, d0 + 86399, auth)
            print("OpenSky", icao, "HTTP", status)
            if status not in (200, 404):
                continue
            answered.add(icao)
            for f in json.loads(text) if status == 200 else []:
                if CALL.match((f.get("callsign") or "").strip().upper()) and f.get("lastSeen", 0) - f["firstSeen"] >= 1200:
                    flights.append({"region": region, "from": icao, "to": f.get("estArrivalAirport"), "hex": f["icao24"].lower(), "a": f["firstSeen"], "b": f["lastSeen"]})
    print("airline departures OpenSky saw:", len(flights))
    if not flights:
        return 1
    wanted, rows = {f["hex"] for f in flights}, collections.defaultdict(list)
    with ThreadPoolExecutor(3) as pool:    # the day and the next, for flights that land after midnight; and the site's files
        site = pool.submit(ways, d0)
        both = list(pool.map(lambda k: tr.read_archive(time.strftime("%Y.%m.%d", time.gmtime(d0 + k * 86400)), wanted, time.time() + 1500), (0, 1)))
        theirs = site.result()
    if None in both:
        return 1
    for got in both:
        for h, r in got.items():
            rows[h] += r
    for f in flights:
        f["pts"], _ = tr.cut_trace(rows[f["hex"]], f["a"], f["b"])
        f["heard"] = len(f["pts"]) >= 8    # what WTD needs to draw a path
    regs = {h: v.split(" ")[-1] for h, v in tr.AIRCRAFT.items()}
    mine = collections.defaultdict(list)
    for f in flights:
        mine[f["from"], regs.get(f["hex"])].append(f["a"])
        f["listed"] = any(r == regs.get(f["hex"]) and abs(t - f["a"]) < 2700 for t, r in theirs[f["from"]])
    print("\nregion | OpenSky saw | adsb.lol has no usable path | not in WTD's own route files | OpenSky knew where it landed | in WTD's files, not seen by OpenSky")
    total = [0] * 5
    for region, icaos in AIRPORTS.items():
        fs = [f for f in flights if f["region"] == region]
        only = sum(1 for i in icaos if i in answered for t, r in theirs[i] if d0 <= t < d0 + 86400 and r and not any(abs(t - a) < 2700 for a in mine.get((i, r), [])))
        row = [len(fs), sum(not f["heard"] for f in fs), sum(not f["listed"] for f in fs), sum(bool(f["to"]) for f in fs), only]
        total = [a + b for a, b in zip(total, row)]
        print(region, *row, sep=" | ")
    print("all", *total, sep=" | ")

    groups = collections.defaultdict(list)
    for f in flights:
        if f["to"] in where and f["from"] in where and f["to"] != f["from"]:
            groups[size(tr.km(where[f["from"]], where[f["to"]]))].append(f)
    random.seed(1)
    print("\nlength | flights | unheard, median: OpenSky, adsb.lol, both together | OpenSky fills 10% or more of the flight | adsb.lol fills 10% or more")
    for name, n in SAMPLE.items():
        got, codes = [], collections.Counter()
        for f in random.sample(groups[name], min(n, len(groups[name]))):
            status, text = tr.ask(f"{tr.API}/tracks/all?icao24={f['hex']}&time={f['a'] + 900}", auth)
            codes[status] += 1
            if status != 200:
                continue
            a, b = f["a"], f["b"]
            sky = [p[0] for p in json.loads(text).get("path") or [] if p[1] is not None and a <= p[0] <= b]
            lol = [r[0] for r in rows[f["hex"]] if r[1] is not None and a <= r[0] <= b]
            got.append((unheard(sky, a, b), unheard(lol, a, b), unheard(sky + lol, a, b)))
        mid = [f"{100 * sorted(g[k] for g in got)[len(got) // 2]:.0f}%" if got else "-" for k in range(3)]
        print(name, f"{len(got)} of {len(groups[name])}", ", ".join(mid), sum(g[1] - g[2] >= .1 for g in got), sum(g[0] - g[2] >= .1 for g in got), dict(codes), sep=" | ")
    return 0


if __name__ == "__main__":
    sys.exit(main())
