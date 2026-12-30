"""Aircraft near an airport right now, for the page's Live runway button.

A phone's browser can't read adsb.lol's live feed (no CORS header), so the page
asks GitHub to run .github/workflows/live.yml, which runs this and prints the answer as a
notice (annotation) that the page reads back through api.github.com. Nothing is stored.

    python tools/live_near.py                 # lat, lon and req from the run's event file ($GITHUB_EVENT_PATH)
    python tools/live_near.py LAT LON REQ     # by hand; prints ::notice title=wtd-live REQ::{json}

The json: {"src": feed, "t": unix time, "ac": [[id, lat, lon, ft or null, ground 0/1, kt, track, fpm, age s]]},
only aircraft below 8,000 ft or on the ground, within about 12 km. The run is public, so it doesn't say which airport
was asked about: positions are given from the airport (degrees north and east of it) and the ids are scrambled.
"""
import hashlib
import json
import os
import sys
import time
import urllib.request

UA = {"User-Agent": "wtd-live/2"}
URL = "https://api.adsb.lol/v2/point/{lat:.3f}/{lon:.3f}/7"     # ODbL 1.0; the only live feed WTD may use (THIRD_PARTY.md)


def get(url):
    for wait in (2, 5, 10, 0):             # it turns some requests away when busy (429)
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=20) as r:
                return json.load(r)
        except Exception:
            if not wait:
                raise
            time.sleep(wait)


def aircraft(j):
    out = []
    for a in j.get("ac") or j.get("aircraft") or []:
        alt = a.get("alt_baro")
        out.append([a.get("hex"), a.get("lat"), a.get("lon"), alt if isinstance(alt, (int, float)) else None,
                    1 if alt == "ground" else 0, a.get("gs"), a.get("track", a.get("true_heading")),
                    a.get("baro_rate", a.get("geom_rate")), a.get("seen_pos", 0)])
    return out


def main(lat, lon, req):
    try:
        ac = aircraft(get(URL.format(lat=lat, lon=lon)))
        keep = [[hashlib.sha256(f"wtd {a[0]}".encode()).hexdigest()[:8], round(a[1] - lat, 5), round(a[2] - lon, 5), None if a[3] is None else round(a[3]), a[4],
                 None if a[5] is None else round(a[5]), None if a[6] is None else round(a[6]),
                 None if a[7] is None else round(a[7]), round(a[8] or 0)]
                for a in ac if a[1] is not None and a[2] is not None and (a[4] or (a[3] is not None and a[3] < 8000))][:150]
        doc = {"src": "adsb.lol", "t": int(time.time()), "n": len(ac), "ac": keep}
    except Exception as e:
        doc = {"err": f"adsb.lol: {e}"[:500], "t": int(time.time())}
    msg = json.dumps(doc, separators=(",", ":")).replace("%", "%25").replace("\r", "").replace("\n", "")
    print(f"::notice title=wtd-live {req}::{msg}")
    print(("from " + doc["src"] + f": {doc['n']} aircraft, {len(doc['ac'])} low") if "src" in doc else doc["err"], file=sys.stderr)


if __name__ == "__main__":
    if len(sys.argv) > 2:
        main(float(sys.argv[1]), float(sys.argv[2]), sys.argv[3] if len(sys.argv) > 3 else "x")
    else:
        with open(os.environ["GITHUB_EVENT_PATH"], encoding="utf-8") as f:
            ev = json.load(f)
        q = ev.get("inputs") or ev.get("client_payload") or {}
        main(float(q["lat"]), float(q["lon"]), q["req"])
