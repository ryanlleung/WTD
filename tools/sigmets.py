#!/usr/bin/env python3
"""Mirror the world's current SIGMETs (official warnings to aircraft of thunderstorms,
severe turbulence, mountain waves, icing, volcanic ash and tropical cyclones) for the page,
plus the Tokyo VAAC's volcanic ash clouds and their forecasts (tools/vaac.py, "vaa": true).

    python tools/sigmets.py OUT_DIR

Writes OUT_DIR/latest.json from NOAA's public aviationweather.gov data API, which sends
no CORS header, so a browser can't read it directly. Standard library only.
"""
import json
import os
import sys
import time
import urllib.request

API = "https://aviationweather.gov/api/data/isigmet?format=json"
UA = "wtd-sigmets/1.0"


def slim(rows, now):
    """The warnings still in force, with only what the page draws and says."""
    out = []
    for s in rows:
        co = s.get("coords") or []
        if not s.get("hazard") or (s.get("validTimeTo") or 0) < now:
            continue
        for ring in (co if co and isinstance(co[0], list) else [co]):      # some have several areas
            pts = [[round(c["lat"], 2), round(c["lon"], 2)] for c in ring
                   if isinstance(c, dict) and isinstance(c.get("lat"), (int, float)) and isinstance(c.get("lon"), (int, float))]
            if len(pts) < 3:
                continue
            out.append({"hazard": s["hazard"], "qual": s.get("qualifier"), "from": s.get("validTimeFrom"), "to": s.get("validTimeTo"),
                        "base": s.get("base"), "top": s.get("top"), "fir": s.get("firName") or s.get("firId"),
                        "dir": s.get("dir"), "spd": s.get("spd"), "pts": pts})
    return out


def main(argv):
    if len(argv) != 2:
        raise SystemExit(__doc__)
    try:
        with urllib.request.urlopen(urllib.request.Request(API, headers={"User-Agent": UA}), timeout=60) as r:
            rows = json.loads(r.read().decode("utf-8", "replace") or "[]")
    except Exception as e:
        print(f"  SIGMETs didn't load: {e!r}", flush=True)
        return 0
    now = int(time.time())
    out = slim(rows, now)
    try:                                   # volcanic ash advisories: the ash cloud now and +6/+12/+18 h
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        from vaac import tokyo_ash
        out += tokyo_ash(now)
    except Exception as e:
        print(f"  volcanic ash advisories failed: {e!r}", flush=True)
    os.makedirs(argv[1], exist_ok=True)
    json.dump({"fetched": now, "source": "aviationweather.gov international SIGMETs", "sigmets": out},
              open(os.path.join(argv[1], "latest.json"), "w"), separators=(",", ":"))
    print(f"  SIGMETs: {len(out)} in force of {len(rows)} listed", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
