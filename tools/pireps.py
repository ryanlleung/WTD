#!/usr/bin/env python3
"""Mirror recent turbulence reports from aircraft (pilot reports and AIREPs) for the page.

    python tools/pireps.py OUT_DIR

Writes OUT_DIR/latest.json: every report of the last 6 hours, worldwide, that says how
bumpy it was (smooth included), from NOAA's public aviationweather.gov data API (no CORS
header, so a browser can't read it). The API gives at most 400 reports per request, so a
box that comes back full is split in four. Reports are mostly over the US and the North
Atlantic; East Asia and Australia have almost none. Standard library only. If a box gets no
answer, the published site's (WTD_SITE) reports still under 6 hours old stay.

Each report: [lat, lon, flight level, time (epoch s), category 0 smooth .. 3 severe, raw text].
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import gtg_route as g  # noqa: E402  (its http_get tries again; standard library only at import)

API = "https://aviationweather.gov/api/data/pirep?format=json&age={age}&bbox={bbox}"
CAP = 400
AGE = 6
# worst word in an intensity -> the page's categories
WORDS = [("EXTM", 3), ("SEV", 3), ("MOD", 2), ("LGT", 1), ("SMTH", 0), ("NEG", 0)]


def get(bbox):
    url = API.format(age=AGE, bbox=",".join(f"{v:g}" for v in bbox))
    text = g.http_get(url, timeout=60).decode("utf-8", "replace")
    return json.loads(text) if text.strip() else []


def one(word):
    for key, c in WORDS:
        if key in word:
            return c
    return None


def category(*words):
    """0-3 from intensity words such as 'MOD', 'NEG'; a range ('LGT-MOD', 'SMTH-LGT') counts as its
    lower end, as pilots use it for bumps between the two. The worse of the two reported layers;
    None when neither says."""
    best = None
    for w in words:
        parts = [c for c in (one(p) for p in (w or "").upper().split("-")) if c is not None]
        if parts:
            best = min(parts) if best is None else max(best, min(parts))
    return best


MISSED = []             # boxes that got no answer


def collect(fetch=get, box=(-90, -180, 90, 180), depth=0, out=None):
    out = {} if out is None else out
    try:
        rows = fetch(box)
    except Exception as e:
        print(f"  reports for {box} didn't load: {e!r}", flush=True)
        MISSED.append(box)
        return out
    if len(rows) >= CAP and depth < 5:
        la0, lo0, la1, lo1 = box
        lm, om = (la0 + la1) / 2, (lo0 + lo1) / 2
        for b in ((la0, lo0, lm, om), (la0, om, lm, lo1), (lm, lo0, la1, om), (lm, om, la1, lo1)):
            collect(fetch, b, depth + 1, out)
            time.sleep(0.5)
        return out
    for r in rows:
        c = category(r.get("tbInt1"), r.get("tbInt2"))
        lat, lon, t = r.get("lat"), r.get("lon"), r.get("obsTime")
        if c is None or not isinstance(lat, (int, float)) or not isinstance(lon, (int, float)) or not t:
            continue
        fl = r.get("fltLvl")
        key = (round(lat, 2), round(lon, 2), t, r.get("acType"))
        out[key] = [round(lat, 2), round(lon, 2), int(fl) if isinstance(fl, (int, float)) else None, int(t), c, (r.get("rawOb") or "")[:160]]
    return out


def main(argv):
    if len(argv) != 2:
        raise SystemExit(__doc__)
    reps, site = list(collect().values()), os.environ.get("WTD_SITE", "").rstrip("/")
    if MISSED and not reps:
        return 1                           # nothing at all: tools/refresh.py keeps the published file
    if MISSED and site:
        try:
            was = json.loads(g.http_get(f"{site}/data/pirep/latest.json", timeout=30, tries=2))["reports"]
            have = {tuple(r) for r in reps}
            reps += [r for r in was if tuple(r) not in have and time.time() - r[3] < AGE * 3600]
        except Exception:
            pass
    reps.sort(key=lambda x: x[3])
    os.makedirs(argv[1], exist_ok=True)
    json.dump({"fetched": int(time.time()), "source": "aviationweather.gov pilot reports and AIREPs", "hours": AGE, "reports": reps},
              open(os.path.join(argv[1], "latest.json"), "w"), separators=(",", ":"))
    n = [sum(r[4] == c for r in reps) for c in range(4)]
    asia = sum(-15 < r[0] < 50 and 90 < r[1] < 155 for r in reps)
    print(f"::notice title=Pilot reports::{len(reps)} in {AGE} h (smooth {n[0]}, light {n[1]}, moderate {n[2]}, severe {n[3]}); {asia} over East Asia and Australia's north", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
