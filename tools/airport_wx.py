#!/usr/bin/env python3
"""Mirror airport weather for the page: the latest observation (METAR) and forecast (TAF).

    python tools/airport_wx.py flights.txt OUT_DIR

Writes OUT_DIR/airports.json for the airports in flights.txt and the large airports the
page lists first (HUBS in site/app.js), and OUT_DIR/r/<letter>.json for every other airport
in site/airports.json that reports, one file per first letter of the ICAO code (the page
fetches the one it needs for an airport that isn't in airports.json). The source is NOAA's public
aviationweather.gov data API, which sends no CORS header, so a browser can't read it
directly. Standard library only; prints and carries on if the API doesn't answer.
"""
import json
import os
import re
import sys
import time
import urllib.request

API = "https://aviationweather.gov/api/data/{kind}?ids={ids}&format=json"
UA = "wtd-airport-wx/1.0"
KEEP_OBS = ("obsTime", "wdir", "wspd", "wgst", "visib", "wxString", "temp", "dewp", "altim", "clouds", "rawOb")
KEEP_FC = ("timeFrom", "timeTo", "fcstChange", "probability", "wdir", "wspd", "wgst", "visib", "wxString", "clouds")


BATCH = 400   # ids per request: 400 answers (checked 15 Dec 2026), 1,000 doesn't


def get(kind, ids):
    url = API.format(kind=kind, ids=",".join(ids))
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=40) as r:
            text = r.read().decode("utf-8", "replace")
        return json.loads(text) if text.strip() else []
    except Exception as e:
        print(f"  airport weather: {kind} for {len(ids)} airports didn't load: {e!r}", flush=True)
        return []


def clouds(rows):
    return [[c.get("cover"), c.get("base")] for c in rows or []]


def slim_obs(m):
    d = {k: m.get(k) for k in KEEP_OBS if m.get(k) is not None}
    d["clouds"] = clouds(m.get("clouds"))
    return d


def slim_taf(t):
    out = []
    for f in t.get("fcsts") or []:
        d = {k: f.get(k) for k in KEEP_FC if f.get(k) is not None}
        d["clouds"] = clouds(f.get("clouds"))
        out.append(d)
    return {"issued": t.get("issueTime"), "from": t.get("validTimeFrom"), "to": t.get("validTimeTo"), "raw": t.get("rawTAF"), "fcsts": out}


def wanted(listing, page):
    """IATA codes: both ends of every listed flight, then the page's large airports."""
    codes = []
    for line in listing.splitlines():
        w = line.split("#")[0].upper().split()
        if len(w) >= 3:
            codes += w[1:3]
    m = re.search(r'const HUBS = new Set\("([A-Z ]+)"', page)
    codes += m.group(1).split() if m else []
    return list(dict.fromkeys(codes))


def main(argv):
    if len(argv) != 3:
        raise SystemExit(__doc__)
    here = os.path.dirname(os.path.abspath(__file__))
    site = os.path.join(here, "..", "site")
    ap = json.load(open(os.path.join(site, "airports.json"), encoding="utf-8"))
    icao = {a[0]: a[1] for a in ap["airports"]}
    page = "".join(open(os.path.join(site, f), encoding="utf-8").read() for f in ("index.html", "app.js") if os.path.exists(os.path.join(site, f)))   # HUBS lives in app.js
    codes = [c for c in wanted(open(argv[1], encoding="utf-8").read(), page) if icao.get(c)]
    back = {icao[c]: c for c in codes}
    out = {c: {} for c in codes}
    ids = list(back)
    for i in range(0, len(ids), 50):
        part = ids[i:i + 50]
        for m in get("metar", part):
            c = back.get(m.get("icaoId"))
            if c and "obs" not in out[c]:
                out[c]["obs"] = slim_obs(m)
        for t in get("taf", part):
            c = back.get(t.get("icaoId"))
            if c and "taf" not in out[c]:
                out[c]["taf"] = slim_taf(t)
    out = {c: v for c, v in out.items() if v}
    os.makedirs(argv[2], exist_ok=True)
    json.dump({"fetched": int(time.time()), "source": "aviationweather.gov METAR and TAF", "airports": out},
              open(os.path.join(argv[2], "airports.json"), "w"), separators=(",", ":"))
    print(f"  airport weather: {len(out)} of {len(codes)} airports", flush=True)
    every(icao, set(codes), os.path.join(argv[2], "r"))
    return 0


def every(icao, done, out_dir):
    """The rest of the airports, by the first letter of their ICAO code."""
    back = {}
    for c, i in icao.items():
        if c not in done and i and re.fullmatch(r"[A-Z]{4}", i):
            back.setdefault(i, c)
    ids, got = sorted(back), {}
    for k in range(0, len(ids), BATCH):
        part = ids[k:k + BATCH]
        for m in get("metar", part):
            c = back.get(m.get("icaoId"))
            if c and "obs" not in got.setdefault(c, {}):
                got[c]["obs"] = slim_obs(m)
        time.sleep(0.7)
        for t in get("taf", part):
            c = back.get(t.get("icaoId"))
            if c and "taf" not in got.setdefault(c, {}):
                got[c]["taf"] = slim_taf(t)
        time.sleep(0.7)
    split = {}
    for c, v in got.items():
        if v:
            split.setdefault(icao[c][0], {})[c] = v
    os.makedirs(out_dir, exist_ok=True)
    now = int(time.time())
    for letter, part in split.items():
        json.dump({"fetched": now, "source": "aviationweather.gov METAR and TAF", "airports": part},
                  open(os.path.join(out_dir, letter + ".json"), "w"), separators=(",", ":"))
    kb = sum(os.path.getsize(os.path.join(out_dir, f)) for f in os.listdir(out_dir)) / 1024
    print(f"::notice title=Airport weather::{sum(map(len, split.values()))} more airports in {len(split)} files, {kb:.0f} KB", flush=True)


if __name__ == "__main__":
    sys.exit(main(sys.argv))
