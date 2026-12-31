#!/usr/bin/env python3
"""Keep the paths that followed flights flew.

    FLIGHTS_KEY=... WTD_SITE=https://... python tools/tracks.py

Run by .github/workflows/track.yml, twice a day for every flight followed, and for one flight when a route is given by
hand (its event says which). The paths of every airline flight of the last week are on the site already (data/ways,
tools/all_routes.py, from adsb.lol's daily archive, ODbL 1.0); this keeps those of the followed flights for longer, and
scores them (tools/avoid.py). The list and the routes are kept sealed on the branch "state" (tools/vault.py).
Of flights adsb.lol has no good path of, the OpenSky Network is asked too, for now (tools/opensky.py, which has the switch).
No other source may be added here without looking at its terms: see THIRD_PARTY.md.

The log is public, so flights are "flight 1", "flight 2" in it, never their number or airports.
"""
import copy
import io
import json
import math
import os
import re
import sys
import time
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import opensky  # noqa: E402
import vault  # noqa: E402

UA = "wtd-tracks/2.0"
SOURCE = "adsb.lol archive (ODbL 1.0)"
BUCKETS = 2048          # files in data/ways
JUMP_TURN = 80          # a sharper turn than this (degrees) on the way means false positions (drop_jumps)
JUMP_KM = 150           # but not this near the ends of the path
JUMP_SPAN = 12          # points looked at either side of one
ARCHIVE = "https://github.com/adsblol/globe_history_{y}/releases/download/{tag}/{name}"
ARCHIVE_API = "https://api.github.com/repos/adsblol/globe_history_{y}/releases/tags/{tag}"
KEEP = 7                # paths to keep per flight
OTHERS = 4              # paths of other flight numbers on the same pair (same direction) to keep as well
TIMES = 10              # takeoffs and aircraft to keep per flight, one per day flown
SKY_S = 20 * 3600       # OpenSky is asked about a flight at most this often by the scheduled runs
UNHEARD_KM, HEARD = 400, 0.8   # and only when no path of its own has this share heard, in steps under UNHEARD_KM
SAME_S = 6 * 3600       # seen starting this close together: the same day's flight
AUTO_KEEP = 25          # flights added by a request: the newest this many are kept
FLIGHT_RE = re.compile(r"^[A-Z0-9]{2}[A-Z]?\d{1,4}[A-Z]?$")
HIDE = {}               # {flight number or callsign: what the log says instead}


def log(*a):
    text = " ".join(str(x) for x in a)
    for word in sorted(HIDE, key=len, reverse=True):
        text = text.replace(word, HIDE[word])
    print(text, flush=True)


def hide(flights):
    """Keep the flights out of the public log: by name here, and GitHub masks them as well."""
    for i, f in enumerate(flights, 1):
        for word in (f["flight"], f.get("callsign")):   # callsigns: in lists saved before 30 Dec
            if word and word not in HIDE:
                HIDE[word] = f"flight {i}"
                if os.environ.get("GITHUB_ACTIONS"):
                    print(f"::add-mask::{word}", flush=True)


def http(url, data=None, headers=None, timeout=40):
    """(status, body text). Status 0 with the error as text if nothing came back."""
    req = urllib.request.Request(url, data=data, headers={"User-Agent": UA, **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")
    except Exception as e:
        return 0, repr(e)


def km(a, b):
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 12742 * math.asin(min(1, math.sqrt(h)))


def bearing(a, b):
    """Rough compass direction from a to b, good enough for points some 25 km apart."""
    return math.degrees(math.atan2(((b[1] - a[1] + 540) % 360 - 180) * math.cos(math.radians((a[0] + b[0]) / 2)), b[0] - a[0]))


def bend(a, b, c):
    """How far the path a, b, c turns at b, 0 to 180 degrees."""
    return abs((bearing(b, c) - bearing(a, b) + 180) % 360 - 180)


def drop_jumps(pts):
    """The path without the false positions aircraft report where GPS is jammed (over the Baltic, say): they jump
    sideways and backwards. Only stretches with a turn no airliner makes on its way (over JUMP_TURN, more than JUMP_KM
    from either end, where holding is normal) are touched. There the points kept are those that make the
    longest smooth way through, each turn over 20 degrees costing a point for every further 10."""
    n = len(pts)
    bad = [i for i in range(1, n - 1) if bend(pts[i - 1], pts[i], pts[i + 1]) > JUMP_TURN
           and min(km(pts[0], pts[i]), km(pts[-1], pts[i])) > JUMP_KM]
    spans = []
    for i in bad:                          # stretches with some good points either side; near ones together
        lo, hi = max(0, i - JUMP_SPAN), min(n - 1, i + JUMP_SPAN)
        if spans and lo <= spans[-1][1]:
            spans[-1][1] = hi
        else:
            spans.append([lo, hi])
    out = list(pts)
    for lo, hi in reversed(spans):
        w = pts[lo:hi + 1]
        best = {(0, j): (1 if j < len(w) - 1 else 0, None) for j in range(1, len(w))}     # (last point but one, last): score, the one before
        for j in range(1, len(w)):
            for i in range(j):
                if (i, j) not in best:
                    continue
                for k in range(j + 1, len(w)):
                    score = best[i, j][0] + 1 - max(0, bend(w[i], w[j], w[k]) - 20) / 10
                    if (j, k) not in best or score > best[j, k][0]:
                        best[j, k] = (score, i)
        at = max((e for e in best if e[1] == len(w) - 1), key=lambda e: best[e][0])
        keep = [at[1]]
        while at:
            keep.append(at[0])
            prev = best[at][1]
            at = None if prev is None else (prev, at[0])
        out[lo:hi + 1] = [w[i] for i in reversed(keep)]
    return out


# ---------- adsb.lol's daily archive
class Chain(io.RawIOBase):
    """Several downloads read as one stream: the archive is one tar file split into parts."""

    def __init__(self, urls, deadline):
        self.urls, self.r, self.deadline, self.got = list(urls), None, deadline, 0

    def readable(self):
        return True

    def readinto(self, b):
        while True:
            if time.time() > self.deadline:
                raise TimeoutError("out of time")
            if self.r is None:
                if not self.urls:
                    return 0
                self.r = urllib.request.urlopen(urllib.request.Request(self.urls.pop(0), headers={"User-Agent": UA}), timeout=60)
            n = self.r.readinto(b)
            if n:
                self.got += n
                return n
            self.r.close()
            self.r = None


def archive_parts(day):
    """Download addresses of the parts of one UTC day's archive ("2026.12.08"), or [] if
    it isn't published yet. Of the two copies, prod and staging, the larger is used."""
    best = (0, [])
    years = [day[:4]] + ([str(int(day[:4]) + 1)] if day.endswith(".12.31") else [])     # 31 December is in the next year's list (2023, 2024 and 2025 were)
    head = {"Accept": "application/vnd.github+json"}
    if os.environ.get("GITHUB_TOKEN"):
        head["Authorization"] = "Bearer " + os.environ["GITHUB_TOKEN"]
    for y, kind in ((y, kind) for y in years for kind in ("prod", "staging")):
        tag = f"v{day}-planes-readsb-{kind}-0"
        status, text = http(ARCHIVE_API.format(y=y, tag=tag), headers=head, timeout=30)
        if status == 200:
            assets = sorted((a["name"], a.get("size", 0), a["browser_download_url"]) for a in json.loads(text).get("assets", []) if ".tar" in a["name"])
            size = sum(a[1] for a in assets)
            if assets and size > best[0]:
                best = (size, [a[2] for a in assets])
        elif status != 404:
            log(f"  archive {tag}: the release list answered HTTP {status}; trying the usual file names")
            urls = []
            for suffix in ("", ".aa", ".ab", ".ac", ".ad", ".ae", ".af"):       # one whole file (2023 and 2024) or parts
                url = ARCHIVE.format(y=y, tag=tag, name=f"{tag}.tar{suffix}")
                try:
                    with urllib.request.urlopen(urllib.request.Request(url, method="HEAD", headers={"User-Agent": UA}), timeout=30):
                        urls.append(url)
                except Exception:
                    if suffix:
                        break
                else:
                    if not suffix:
                        break
            if urls and not best[1]:
                best = (1, urls)
    return best[1]


def utc_day(t):
    return time.strftime("%Y.%m.%d", time.gmtime(t))


def asked(event):
    """The flight a run was started for: {flight, from, to, via, levels, flown} from a workflow_dispatch or a
    repository_dispatch, or None for a scheduled run."""
    q = event.get("inputs") or event.get("client_payload") or {}
    return q if q.get("flight") else None


def add(flights, q, codes):
    """Put a flight on the list: "added", "listed" (already there), "route" (the number is followed on
    another pair of airports) or "bad". Only the newest AUTO_KEEP flights added so stay; returns (what, dropped)."""
    flight, frm, to = (str(q.get(k) or "").replace(" ", "").upper() for k in ("flight", "from", "to"))
    if not FLIGHT_RE.match(flight) or frm not in codes or to not in codes or frm == to:
        return "bad", []
    old = next((f for f in flights if f["flight"] == flight), None)
    if old:
        return ("listed" if (old["from"], old["to"]) == (frm, to) else "route"), []
    f = {"flight": flight, "from": frm, "to": to, "auto": True}
    flights.append(f)
    auto = [x for x in flights if x.get("auto")]
    gone = auto[:max(0, len(auto) - AUTO_KEEP)]
    flights[:] = [x for x in flights if x not in gone]
    return "added", gone


def by_hand(d, q):
    """A path given with the request ("via": [[lat, lon]], "levels": [[share, flight level]], "flown": [takeoff,
    landing] in seconds), for a flight the receivers can't see. It goes first and is followed as it stands."""
    if q.get("levels"):
        d["levels"] = [[float(a), int(fl)] for a, fl in q["levels"]]
    if q.get("via"):
        when = q.get("flown")
        t = {"day": int(when[0]) * 1000 if when else None, "hand": True, "pts": [[round(float(a), 2), round(float(b), 2)] for a, b in q["via"]]}
        if when:
            t["end"] = int(when[1])
        d["tracks"] = [t] + [x for x in d["tracks"] if not x.get("hand")]


def bucket(pair):
    """Which of the site's files (data/ways) a pair of airports is in; waysUrl in site/app.js does the same."""
    h = 0
    for c in pair:
        h = (h * 31 + ord(c)) % 1000003
    return h % BUCKETS


def unline(text):
    """Pairs of whole numbers from their text (polyline in tools/all_routes.py)."""
    vals, v, k = [], 0, 0
    for c in text:
        b = ord(c) - 63
        v |= (b & 31) << k
        k += 5
        if b < 32:
            vals.append(~(v >> 1) if v & 1 else v >> 1)
            v = k = 0
    out, x, y = [], 0, 0
    for dx, dy in zip(vals[::2], vals[1::2]):
        x, y = x + dx, y + dy
        out.append([x, y])
    return out


def ready(ways, flight):
    """(this number's rows, the newest of each other number, newest first) of one pair of airports in the site's file."""
    own = ways.get(flight) or []
    rest = [r for no, rows in ways.items() if no != flight for r in (rows[:1] if no else rows)]
    return own, sorted((r for r in rest if r[3]), key=lambda r: -abs(r[0]))


def merge(old, new, key, keep):
    """Both lists' rows, newest first, one per flight (starts SAME_S apart); the new one where both have it."""
    out = list(new)
    for r in old:
        if all(abs(key(r) - key(n)) >= SAME_S for n in new):
            out.append(r)
    return sorted(out, key=lambda r: -key(r))[:keep]


def update(d, ways):
    """Add what the site knows of a flight's pair of airports to its file, in place."""
    if d.get("source") != SOURCE:          # times, aircraft and paths from sources used before 30 Dec 2026 go
        for k in ("seen", "flown", "planes", "callsign", "no_archive", "fetched"):
            d.pop(k, None)
        d["tracks"] = [{**t, "other": True} if d.get("pair") and not t.get("hand") else t for t in d["tracks"] if t.get("hand") or t.get("src") == "adsb.lol"]
        d["source"], d["flown"], d["fetched"] = SOURCE, [], 0
    own, rest = ready(ways, d["flight"])

    def track(r, other):
        t = {"day": abs(r[0]) * 1000, "src": "adsb.lol", "pts": [[a / 100, b / 100] for a, b in unline(r[3])], "prof": [[f / 1000, fl * 10] for f, fl in unline(r[4])]}
        if r[1]:
            t["end"] = r[1]
        if r[2]:
            t["ac"] = r[2]
        return {**t, "other": True} if other else t
    day, tr = lambda t: t["day"] / 1000, d["tracks"]
    got = [t for t in tr if t.get("hand")]
    for other, rows, keep in ((False, [r for r in own if r[3]], KEEP), (True, rest[:OTHERS], OTHERS)):
        was = [t for t in tr if not t.get("hand") and bool(t.get("other")) == other]
        new = [track(r, other) for r in rows]
        for t in new:                      # its score stays with it
            t.update({"avoid": o["avoid"] for o in was if "avoid" in o and (o["day"] == t["day"] or not other and abs(day(o) - day(t)) < SAME_S)})
        if other:                          # several a day
            have = {t["day"] for t in new}
            got += sorted(new + [t for t in was if t["day"] not in have], key=lambda t: -t["day"])[:keep]
        else:
            got += merge(was, new, day, keep)
    d["tracks"] = got
    d["flown"] = merge(d["flown"], [[r[0], r[1] or None] for r in own if r[0] > 0], lambda f: f[0], TIMES)
    planes = merge(d.get("planes") or [], [[abs(r[0]) * 1000, r[2]] for r in own if r[2]], lambda p: p[0] / 1000, TIMES)
    if planes:
        d["planes"] = planes
    d["pair"] = not any(not t.get("other") for t in d["tracks"]) and bool(d["tracks"])


def fetch(routes, site, now=None):
    """Bring the routes of these flights ({flight number: its file}) up to date from the site's files, in place."""
    files = {}
    for name, d in routes.items():
        pair, before = d["from"] + d["to"], copy.deepcopy(d)
        url = f"{site}/data/ways/{bucket(pair)}.json"
        if url not in files:
            status, text = http(url)
            files[url] = json.loads(text) if status == 200 else {} if status == 404 else None
            if files[url] is None:
                log(f"  {name}: the site's routes answered HTTP {status}")
        if files[url] is None:             # as it is until next time
            continue
        update(d, (files[url] or {}).get(pair) or {})
        if d != before:
            d["fetched"] = int(now or time.time())
        log(f"  {name}: {sum(not t.get('other') for t in d['tracks'])} paths, {sum(bool(t.get('other')) for t in d['tracks'])} of other numbers")


def heard(pts, a, b):
    """The share of a path between two airports that receivers heard (trackCover in site/app.js)."""
    p = [a, *pts, b]
    d = [km(x, y) for x, y in zip(p, p[1:])]
    return sum(x for x in d if x < UNHEARD_KM) / (sum(d) or 1)


def fetch_sky(routes, airports, site, asked=False, now=None, sky=None):
    """Ask OpenSky about the flights adsb.lol has no good path of, in place. airports: {code: (lat, lon, ICAO code)}."""
    now, todo = now or time.time(), []
    for name, d in routes.items():
        opensky.drop(d, now)
        a, b = airports[d["from"]], airports[d["to"]]
        good = any(t.get("hand") or t.get("src") == "adsb.lol" and not t.get("other") and heard(t["pts"], a, b) >= HEARD for t in d["tracks"])
        if opensky.ON and not good and now - d.get("sky", 0) > (3600 if asked else SKY_S):
            todo.append(name)
    if not todo:
        return
    sky = sky or opensky.OpenSky(http, log=log)
    status, text = http(site + "/data/flights/index.json")
    codes = json.loads(text).get("codes", {}) if status == 200 else {}
    for name in todo:
        d, m = routes[name], re.match(r"([A-Z0-9]{2})0*(\d+)", name)
        calls = {al + zeros + m[2] for al, two in codes.items() if m and two == m[1] for zeros in ("", "0", "00")}
        try:
            if opensky.add(d, sky, airports[d["from"]][2], airports[d["to"]][2], calls, now, archive_parts, drop_jumps):
                log(f"  {name}: {sum(t.get('src') == opensky.SRC for t in d['tracks'])} paths from OpenSky")
        except Exception as e:             # it is only an extra
            log(f"  {name}: OpenSky {type(e).__name__}")


def blank(f):
    return {"flight": f["flight"], "from": f["from"], "to": f["to"], "fetched": 0, "tracks": [], "levels": [], "flown": [], "pair": False, "source": SOURCE}


def main():
    secret, old = os.environ.get("FLIGHTS_KEY"), os.environ.get("OLD_FLIGHTS_KEY")
    if not (secret or old):
        raise SystemExit("No FLIGHTS_KEY among the repository's secrets, so the list of flights can't be kept.")
    if not secret:
        log("::warning title=Flights::No FLIGHTS_KEY among the repository's secrets: the list is still locked with the old one, which has to stay until FLIGHTS_KEY is set.")
    here = os.path.dirname(os.path.abspath(__file__))
    ap = json.load(open(os.path.join(here, "..", "site", "airports.json"), encoding="utf-8"))["airports"]
    coords = {a[0]: (a[3], a[4]) for a in ap}
    path = os.environ.get("GITHUB_EVENT_PATH")
    q = asked(json.load(open(path, encoding="utf-8"))) if path and os.path.exists(path) else None
    if q:
        hide([{"flight": str(q.get("flight") or "").replace(" ", "").upper()}])
    sha, files = vault.pull()
    v = vault.Vault(secret or old, files, old)
    if v.lost:                             # saving now would replace the only copy
        raise SystemExit("The saved list of flights doesn't open with this key (has it changed?). Nothing was touched: put the old key back.")
    todo, what, gone = v.flights, None, []
    if q:
        what, gone = add(v.flights, q, coords)
        if what in ("bad", "route"):
            raise SystemExit("That number is already followed on another pair of airports." if what == "route" else "That doesn't look like a flight.")
        todo = [f for f in v.flights if f["flight"] == str(q["flight"]).replace(" ", "").upper()]
    hide(v.flights)
    routes = {f["flight"]: v.get(f["flight"]) or blank(f) for f in todo if f["from"] in coords and f["to"] in coords}
    todo = [f for f in todo if f["flight"] in routes]
    before = copy.deepcopy(routes)
    if q:
        by_hand(routes[todo[0]["flight"]], q)
    site = os.environ.get("WTD_SITE", "").rstrip("/")
    fetch(routes, site)
    fetch_sky(routes, {a[0]: (a[3], a[4], a[1]) for a in ap}, site, bool(q))
    try:                                   # did each path go round the rough air? (needs numpy and pillow; a request leaves it to the next scheduled run)
        if not q:
            import avoid
            avoid.add_avoid(routes, coords, time.time(), log)
    except Exception as e:
        log(f"  avoid: {type(e).__name__}")
    for _ in range(5):                     # save: again on top of the newest state if another run saved meanwhile
        for f in gone:
            v.drop(f)
        for f in v.flights:
            f.pop("callsign", None)        # from a source used before; the number is enough
        for f in todo:
            v.put(f["flight"], routes[f["flight"]])
        v.save_list()
        if vault.push(v.files, sha):
            break
        sha, files = vault.pull()
        v = vault.Vault(secret or old, files, old)
        if v.lost:
            raise SystemExit("The saved list of flights changed its key meanwhile. Nothing was touched.")
        if q:
            gone = add(v.flights, q, coords)[1]
    else:
        raise SystemExit("The routes couldn't be saved to the state branch.")
    n = sum(len(d["tracks"]) for d in routes.values())
    log(f"::notice title=Past routes::{len(todo)} of {len(v.flights)} flights looked at, {n} paths kept" + (f"; {what}" if what else "") + ("; the list has its new key" if v.old else ""))
    if os.environ.get("GITHUB_OUTPUT"):    # a new deploy only when the site would show something new
        with open(os.environ["GITHUB_OUTPUT"], "a") as f:
            f.write(f"changed={'true' if q or sha is None or routes != before else 'false'}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
