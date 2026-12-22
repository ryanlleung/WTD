#!/usr/bin/env python3
"""Mirror airport weather for the page: the latest observation (METAR) and forecast (TAF).

    python tools/airport_wx.py OUT_DIR

Writes OUT_DIR/airports.json for the large airports the page lists first (HUBS in site/app.js),
and OUT_DIR/r/<letter>.json for every other airport in site/airports.json that reports, one
file per first letter of the ICAO code (the page fetches the one it needs for an airport that
isn't in airports.json). The source is NOAA's public aviationweather.gov data API, which sends
no CORS header, so a browser can't read it directly. Standard library only. Airports whose request
got no answer keep what the published site (WTD_SITE) has for them; every report carries its own time.
"""
import json
import os
import re
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import gtg_route as g  # noqa: E402  (its http_get tries again; standard library only at import)

API = "https://aviationweather.gov/api/data/{kind}?ids={ids}&format=json"
KEEP_OBS = ("obsTime", "wdir", "wspd", "wgst", "visib", "wxString", "temp", "dewp", "altim", "clouds", "rawOb")
KEEP_FC = ("timeFrom", "timeTo", "fcstChange", "probability", "wdir", "wspd", "wgst", "visib", "wxString", "clouds")


BATCH = 400   # ids per request: 400 answers (checked 15 Dec 2026), 1,000 doesn't


MISSED = set()   # (kind, ICAO code) of requests that got no answer


def get(kind, ids):
    try:
        text = g.http_get(API.format(kind=kind, ids=",".join(ids)), timeout=40).decode("utf-8", "replace")
        return json.loads(text) if text.strip() else []
    except Exception as e:
        print(f"  airport weather: {kind} for {len(ids)} airports didn't load: {e!r}", flush=True)
        MISSED.update((kind, i) for i in ids)
        return []


def keep_old(out, icao, codes, name):
    """Give airports whose request failed what the published site has for them."""
    lost = [c for c in codes if ("metar", icao[c]) in MISSED or ("taf", icao[c]) in MISSED]
    site = os.environ.get("WTD_SITE", "").rstrip("/")
    if not lost or not site:
        return
    try:
        was = json.loads(g.http_get(f"{site}/data/wx/{name}", timeout=30, tries=2))["airports"]
    except Exception:
        return
    for c in lost:
        for kind, key in (("metar", "obs"), ("taf", "taf")):
            if (kind, icao[c]) in MISSED and key in was.get(c, {}):
                out.setdefault(c, {}).setdefault(key, was[c][key])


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


def wanted(page):
    """IATA codes of the page's large airports."""
    m = re.search(r'const HUBS = new Set\("([A-Z ]+)"', page)
    return list(dict.fromkeys(m.group(1).split())) if m else []


def main(argv):
    if len(argv) != 2:
        raise SystemExit(__doc__)
    here = os.path.dirname(os.path.abspath(__file__))
    site = os.path.join(here, "..", "site")
    ap = json.load(open(os.path.join(site, "airports.json"), encoding="utf-8"))
    icao = {a[0]: a[1] for a in ap["airports"]}
    page = "".join(open(os.path.join(site, f), encoding="utf-8").read() for f in ("index.html", "app.js") if os.path.exists(os.path.join(site, f)))   # HUBS lives in app.js
    codes = [c for c in wanted(page) if icao.get(c)]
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
    keep_old(out, icao, codes, "airports.json")
    out = {c: v for c, v in out.items() if v}
    if not out:
        return 1                           # nothing at all: tools/refresh.py keeps the published files
    os.makedirs(argv[1], exist_ok=True)
    json.dump({"fetched": int(time.time()), "source": "aviationweather.gov METAR and TAF", "airports": out},
              open(os.path.join(argv[1], "airports.json"), "w"), separators=(",", ":"))
    print(f"  airport weather: {len(out)} of {len(codes)} airports", flush=True)
    every(icao, set(codes), os.path.join(argv[1], "r"))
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
    for letter in {i[0] for k, i in MISSED if i in back}:
        keep_old(got, icao, [c for i, c in back.items() if i[0] == letter], f"r/{letter}.json")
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
