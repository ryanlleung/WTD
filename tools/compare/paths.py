#!/usr/bin/env python3
"""The second half of opensky.py on its own: how much of a flight's path OpenSky and adsb.lol each heard. Fewer airports and
flights, as OpenSky allows few paths a day and WTD's own collection needs them too. Only counts are printed.
Run again on 30 Dec, once the daily allowance was back."""
import calendar
import collections
import json
import os
import random
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import opensky as o  # noqa: E402

tr = o.tr
EACH = 9


def get(url, auth):
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": tr.UA, **auth}), timeout=40) as r:
            return r.status, r.read(), r.headers
    except urllib.error.HTTPError as e:
        return e.code, b"", e.headers


def main():
    d0 = calendar.timegm(time.strptime(sys.argv[1], "%Y-%m-%d"))
    auth = {"Authorization": "Bearer " + tr.get_token(os.environ["OPENSKY_CLIENT_ID"], os.environ["OPENSKY_CLIENT_SECRET"])}
    where = {r[1]: (r[3], r[4]) for r in json.load(open(os.path.join(o.HERE, "..", "..", "site", "airports.json"), encoding="utf-8"))["airports"]}
    random.seed(2)
    groups, left = collections.defaultdict(list), None
    for icao in ("EDDF", "VHHH", "VIDP", "KATL", "FAOR"):
        status, body, h = get(f"{tr.API}/flights/departure?airport={icao}&begin={d0}&end={d0 + 86399}", auth)
        print(icao, status, "left:", h.get("X-Rate-Limit-Remaining"))
        for f in json.loads(body) if status == 200 else []:
            to = f.get("estArrivalAirport")
            if o.CALL.match((f.get("callsign") or "").strip().upper()) and to in where and to != icao and f["lastSeen"] - f["firstSeen"] > 1200:
                groups[o.size(tr.km(where[icao], where[to]))].append((f["icao24"].lower(), f["firstSeen"], f["lastSeen"]))
    got = {}
    for name in o.SAMPLE:
        got[name] = []
        for f in random.sample(groups[name], min(EACH, len(groups[name]))):
            status, body, h = get(f"{tr.API}/tracks/all?icao24={f[0]}&time={f[1] + 900}", auth)
            if status == 429:
                print("paths used up; OpenSky says wait (s):", h.get("X-Rate-Limit-Retry-After-Seconds"), "left:", h.get("X-Rate-Limit-Remaining"))
                break
            if status == 200:
                got[name].append((f, [p[0] for p in json.loads(body).get("path") or [] if p[1] is not None]))
            left = h.get("X-Rate-Limit-Remaining")
        else:
            print(name, len(got[name]), "paths, left:", left)
            continue
        break
    wanted = {f[0] for rows in got.values() for f, _ in rows}
    if not wanted:
        return 0
    with ThreadPoolExecutor(2) as pool:
        both = list(pool.map(lambda k: tr.read_archive(time.strftime("%Y.%m.%d", time.gmtime(d0 + k * 86400)), wanted, time.time() + 900), (0, 1)))
    print("\nlength | paths | unheard, median: OpenSky, adsb.lol, both together | mean, the same | OpenSky fills 10% or more of the flight | adsb.lol does")
    for name, rows in got.items():
        out = []
        for (h, a, b), sky in rows:
            lol = [r[0] for day in both for r in (day or {}).get(h, []) if r[1] is not None]
            out.append((o.unheard(sky, a, b), o.unheard(lol, a, b), o.unheard(sky + lol, a, b)))
        if out:
            mid = ", ".join(f"{100 * sorted(g[k] for g in out)[len(out) // 2]:.0f}%" for k in range(3))
            mean = ", ".join(f"{100 * sum(g[k] for g in out) / len(out):.0f}%" for k in range(3))
            print(name, len(out), mid, mean, sum(g[1] - g[2] >= .1 for g in out), sum(g[0] - g[2] >= .1 for g in out), sep=" | ")
    return 0


if __name__ == "__main__":
    sys.exit(main())
