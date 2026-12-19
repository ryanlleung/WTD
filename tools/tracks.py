#!/usr/bin/env python3
"""Collect the paths that listed flights flew on recent days.

    OPENSKY_CLIENT_ID=... OPENSKY_CLIENT_SECRET=... python tools/tracks.py flights.txt OUT_DIR

Writes OUT_DIR/<FLIGHT>.json for each flight in the list, for the page to draw and to
read the forecast along. The OpenSky Network (a free account's API client) says which
aircraft flew the flight each day and when, and gives a partial path. The fuller path
and the flown altitudes then come from adsb.lol's public daily archive
(github.com/adsblol/globe_history_YYYY, a few GB a day, read as a stream), a couple of
new days per run. Standard library only. It never raises on a network problem: it
prints what happened and moves on, so the forecast still deploys.
"""
import calendar
import gzip
import io
import json
import math
import os
import sys
import tarfile
import time
import urllib.error
import urllib.parse
import urllib.request

TOKEN_URL = "https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token"
API = "https://opensky-network.org/api"
ADSBDB = "https://api.adsbdb.com/v0/callsign/"
UA = "wtd-tracks/1.0"
DAYS_BACK = 6           # how far back to look for a flight
WANT = 3                # paths to keep per flight
MIN_GAP_KM = 25         # thin the path to points at least this far apart
FRESH_H = 20            # reuse the published file if it is newer than this
ARCHIVE = "https://github.com/adsblol/globe_history_{y}/releases/download/{tag}/{name}"
ARCHIVE_API = "https://api.github.com/repos/adsblol/globe_history_{y}/releases/tags/{tag}"
ARCHIVE_KEEP = 7        # archive paths to keep per flight
ARCHIVE_DAYS = 2        # archive days to read per run; the rest wait for the next run
ARCHIVE_SECONDS = 900   # stop reading archives after this long


def log(*a):
    print(*a, flush=True)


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


def get_token(client_id, secret):
    body = urllib.parse.urlencode({"grant_type": "client_credentials", "client_id": client_id, "client_secret": secret}).encode()
    status, text = http(TOKEN_URL, body, {"Content-Type": "application/x-www-form-urlencoded"})
    if status != 200:
        log(f"OpenSky login failed: HTTP {status}: {text[:200]}")
        return None
    return json.loads(text).get("access_token")


def parse_list(text):
    """[(flight, from, to, callsign or None, via, levels, when)] from the lines of flights.txt.
    when is [takeoff, landing] in unix seconds for a hand-entered path, from a word such
    as FLOWN 2026-12-08T11:36/20:13 (UTC), or None.
    via is the hand-entered path, [[lat, lon]], from the words after VIA. levels is the
    hand-entered altitude profile, [[share of the flight, flight level]], from words such
    as 320@0 340@0.37 after LEVELS. Each is [] if it isn't given."""
    out = []
    for line in text.splitlines():
        w = line.split("#")[0].upper().split()
        via, levels, when = [], [], None
        if "FLOWN" in w:
            k = w.index("FLOWN")
            try:
                start, end = w[k + 1].split("/")
                t0 = calendar.timegm(time.strptime(start, "%Y-%m-%dT%H:%M"))
                t1 = calendar.timegm(time.strptime(start[:11] + end, "%Y-%m-%dT%H:%M"))
                when = [t0, t1 if t1 > t0 else t1 + 86400]
            except (ValueError, IndexError):
                when = None
            w = w[:k] + w[k + 2:]
        if "NEXT" in w:                  # a flight still to come, for tools/route_report.py
            k = w.index("NEXT")
            w = w[:k] + w[k + 2:]
        if "LEVELS" in w:
            k = w.index("LEVELS")
            j = w.index("VIA") if "VIA" in w[k:] else len(w)
            for word in w[k + 1:j]:
                try:
                    fl, at = (float(x) for x in word.split("@"))
                except ValueError:
                    continue
                if 50 <= fl <= 600 and 0 <= at < 1:
                    levels.append([round(at, 3), int(fl)])
            levels.sort()
            w = w[:k] + w[j:]
        if "VIA" in w:
            k = w.index("VIA")
            for word in w[k + 1:]:
                try:
                    la, lo = (float(x) for x in word.split(","))
                except ValueError:
                    continue
                if abs(la) <= 90 and abs(lo) <= 180:
                    via.append([round(la, 2), round(lo, 2)])
            w = w[:k]
        if len(w) >= 3:
            out.append((w[0], w[1], w[2], w[3] if len(w) > 3 else None, via, levels, when))
    return out


def km(a, b):
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 12742 * math.asin(min(1, math.sqrt(h)))


def thin_path(path):
    """OpenSky's [time, lat, lon, altitude, heading, on_ground] rows -> [[lat, lon]] in the air, thinned."""
    pts = []
    for p in path or []:
        if len(p) < 6 or p[1] is None or p[2] is None or p[5]:
            continue
        q = [round(p[1], 2), round(p[2], 2)]
        if not pts or km(pts[-1], q) >= MIN_GAP_KM:
            pts.append(q)
    return pts


def pick_flights(rows, callsign, to_icao):
    """This callsign's departures, newest first. Arrival airport must match when OpenSky knows it."""
    hit = [f for f in rows if (f.get("callsign") or "").strip().upper() == callsign
           and f.get("estArrivalAirport") in (None, "", to_icao)]
    return sorted(hit, key=lambda f: -f["firstSeen"])


def pair_flights(rows, to_icao):
    """Any departure OpenSky saw arrive at to_icao, newest first: for a number that didn't fly lately."""
    hit = [f for f in rows if f.get("estArrivalAirport") == to_icao and (f.get("callsign") or "").strip()]
    return sorted(hit, key=lambda f: -f["firstSeen"])


def flown_times(found, to_icao):
    """[[first seen, last seen]] per flight, newest first. The last time is None unless
    OpenSky saw the aircraft arrive at the destination."""
    return [[f["firstSeen"], f["lastSeen"] if f.get("estArrivalAirport") == to_icao and f.get("lastSeen") else None]
            for f in sorted(found, key=lambda f: -f["firstSeen"])]


def collect(flight, frm, to, callsign, token, now=None):
    """(the newest flown paths of one flight, [{"day": ms, "pts": [[lat, lon]]}];
    when it was first and last seen on each recent day, [[takeoff, landing or None]] in seconds)."""
    now = int(now or time.time())
    auth = {"Authorization": "Bearer " + token}
    found, rows = [], []
    for k in range(DAYS_BACK):
        end = now - k * 86400
        status, text = http(f"{API}/flights/departure?airport={frm['icao']}&begin={end - 86400}&end={end}", headers=auth)
        if status == 404:
            continue                       # OpenSky's way of saying "none that day"
        if status != 200:
            log(f"  {flight}: departures from {frm['icao']} answered HTTP {status}: {text[:160]}")
            break
        day = json.loads(text)
        rows += day
        if callsign:
            found += pick_flights(day, callsign, to["icao"])
    pair = not found
    if pair:                               # the number didn't fly lately (or isn't known): any flight on the pair
        found = pair_flights(rows, to["icao"])
        if found:
            log(f"  {flight}: none as {callsign or 'its callsign'}; using {len(found)} other flights {frm['icao']}-{to['icao']}")
    tracks = []
    for f in found[:WANT]:
        status, text = http(f"{API}/tracks/all?icao24={f['icao24']}&time={f['firstSeen'] + 900}", headers=auth)
        if status != 200:
            log(f"  {flight}: track of {f['icao24']} answered HTTP {status}: {text[:160]}")
            continue
        pts = thin_path(json.loads(text).get("path"))
        if len(pts) >= 8:
            tracks.append({"day": f["firstSeen"] * 1000, "pts": pts})
    log(f"  {flight} ({callsign}): {len(found)} recent flights seen, {len(tracks)} paths kept")
    seen = [{"icao24": f["icao24"], "first": f["firstSeen"], "last": f.get("lastSeen")} for f in found]
    return tracks, [] if pair else flown_times(found, to["icao"]), seen, pair   # other flights' times say nothing of this one's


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
    y, best = day[:4], (0, [])
    head = {"Accept": "application/vnd.github+json"}
    if os.environ.get("GITHUB_TOKEN"):
        head["Authorization"] = "Bearer " + os.environ["GITHUB_TOKEN"]
    for kind in ("prod", "staging"):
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
            for suffix in ("aa", "ab", "ac", "ad", "ae", "af"):
                url = ARCHIVE.format(y=y, tag=tag, name=f"{tag}.tar.{suffix}")
                try:
                    with urllib.request.urlopen(urllib.request.Request(url, method="HEAD", headers={"User-Agent": UA}), timeout=30):
                        urls.append(url)
                except Exception:
                    break
            if urls and not best[1]:
                best = (1, urls)
    return best[1]


AIRCRAFT = {}           # {icao24: "B77W B-KPI"}, filled as archives are read


def read_archive(day, wanted, deadline):
    """{icao24: trace rows as [unix time, lat, lon, altitude ft or "ground" or None]} for
    the wanted aircraft on one UTC day. None if the day isn't published or reading failed."""
    urls = archive_parts(day)
    if not urls:
        log(f"  archive {day}: not published yet")
        return None
    names = {f"trace_full_{h.lower()}.json": h.lower() for h in wanted}
    out, src = {}, Chain(urls, deadline)
    try:
        with tarfile.open(fileobj=io.BufferedReader(src, 1 << 20), mode="r|*") as tar:
            for m in tar:
                h = names.get(os.path.basename(m.name))
                if not h or not m.isfile():
                    continue
                raw = tar.extractfile(m).read()
                if raw[:2] == b"\x1f\x8b":
                    raw = gzip.decompress(raw)
                j = json.loads(raw)
                t0 = float(j.get("timestamp") or 0)
                out[h] = [[t0 + r[0], r[1], r[2], r[3]] for r in j.get("trace", []) if len(r) >= 4]
                AIRCRAFT[h] = " ".join(str(x) for x in (j.get("t"), j.get("r")) if x)   # type and registration
                if len(out) == len(names):
                    break
    except Exception as e:
        log(f"  archive {day}: stopped after {src.got / 1e9:.1f} GB: {e!r}")
        return None
    log(f"  archive {day}: read {src.got / 1e9:.1f} GB, found {len(out)} of {len(names)} aircraft")
    return out


def cut_trace(rows, first, last):
    """One flight out of an aircraft's day: ([[lat, lon]] thinned, [[share of the flight,
    flight level]]). rows are [unix time, lat, lon, altitude]; first and last are when the
    flight was seen to start and end (last may be None)."""
    end = (last or first + 20 * 3600) + 900
    air = [r for r in rows if first - 900 <= r[0] <= end and r[1] is not None and r[2] is not None
           and isinstance(r[3], (int, float)) and r[3] > 200]
    air.sort(key=lambda r: r[0])
    if last is None:                       # no landing time: stop at the first long stay out of sight after two hours
        for i in range(1, len(air)):
            if air[i][0] - air[i - 1][0] > 3 * 3600 and air[i - 1][0] - first > 2 * 3600:
                air = air[:i]
                break
    if len(air) < 2:
        return [], []
    pts, prof, t0, span = [], [], air[0][0], max(1.0, air[-1][0] - air[0][0])
    for r in air:
        q = [round(r[1], 2), round(r[2], 2)]
        if not pts or km(pts[-1], q) >= MIN_GAP_KM:
            pts.append(q)
        f, fl = round((r[0] - t0) / span, 3), int(round(r[3] / 1000.0) * 10)
        if not prof or (f - prof[-1][0] >= 0.01 and fl != prof[-1][1]) or f - prof[-1][0] >= 0.05:
            prof.append([f, fl])
    return pts, prof


def utc_day(t):
    return time.strftime("%Y.%m.%d", time.gmtime(t))


def add_archive(files, now=None, reader=read_archive):
    """Fill in archive paths for flights OpenSky saw. files is {flight: its dict}, changed
    in place. Newest days first, ARCHIVE_DAYS days per run."""
    now = now or time.time()
    deadline, jobs = now + ARCHIVE_SECONDS, []
    for name, d in files.items():
        have = {t["day"] for t in d.get("tracks", []) if t.get("src") == "adsb.lol"}
        for s in d.get("seen") or []:
            if s["first"] * 1000 in have or s["first"] in (d.get("no_archive") or []) or now - s["first"] > 9 * 86400:
                continue
            days = sorted({utc_day(s["first"]), utc_day(s.get("last") or s["first"])})
            if all(now - calendar.timegm(time.strptime(x, "%Y.%m.%d")) > 86400 for x in days):   # a day must be over
                jobs.append((s["first"], name, s, days))
    jobs.sort(key=lambda j: -j[0])
    chosen, traces = [], {}
    for j in jobs:
        if len(set(chosen) | set(j[3])) <= ARCHIVE_DAYS:
            chosen = sorted(set(chosen) | set(j[3]))
    for day in chosen:
        wanted = {j[2]["icao24"] for j in jobs if day in j[3]}
        traces[day] = reader(day, wanted, deadline)
    for first, name, s, days in jobs:
        if not all(x in traces and traces[x] is not None for x in days):
            continue
        rows = [r for x in days for r in traces[x].get(s["icao24"].lower(), [])]
        pts, prof = cut_trace(rows, s["first"], s.get("last"))
        d = files[name]
        if len(pts) < 8:
            d.setdefault("no_archive", []).append(s["first"])
            d["no_archive"] = d["no_archive"][-30:]
            log(f"  {name}: the archive has too little of the flight of {utc_day(s['first'])}")
            continue
        d["tracks"] = [t for t in d["tracks"] if t.get("hand") or t.get("src") == "adsb.lol" or t.get("day") != s["first"] * 1000]
        d["tracks"].append({"day": s["first"] * 1000, "src": "adsb.lol", "pts": pts, "prof": prof})
        if AIRCRAFT.get(s["icao24"].lower()):
            d["tracks"][-1]["ac"] = AIRCRAFT[s["icao24"].lower()]
        log(f"  {name}: archive path of {utc_day(s['first'])}: {len(pts)} points")
    for d in files.values():               # by hand first, then the archive's newest, then OpenSky's
        tr = d.get("tracks", [])
        arch = sorted((t for t in tr if t.get("src") == "adsb.lol"), key=lambda t: -t["day"])[:ARCHIVE_KEEP]
        d["tracks"] = [t for t in tr if t.get("hand")] + arch + [t for t in tr if not t.get("hand") and t.get("src") != "adsb.lol"]


def main(argv):
    if len(argv) != 3:
        raise SystemExit(__doc__)
    listing, out_dir = argv[1], argv[2]
    here = os.path.dirname(os.path.abspath(__file__))
    ap = json.load(open(os.path.join(here, "..", "site", "airports.json"), encoding="utf-8"))
    airports = {a[0]: {"code": a[0], "icao": a[1], "name": a[2]} for a in ap["airports"]}
    flights = parse_list(open(listing, encoding="utf-8").read())
    os.makedirs(out_dir, exist_ok=True)
    cid, secret = os.environ.get("OPENSKY_CLIENT_ID"), os.environ.get("OPENSKY_CLIENT_SECRET")
    site = os.environ.get("WTD_SITE", "").rstrip("/")
    token, files = None, {}
    for flight, a, b, callsign, via, levels, when in flights:
        if a not in airports or b not in airports:
            log(f"  {flight}: unknown airport in {a} {b}; skipped")
            continue
        d = None
        if site:                           # what the site already has, to save OpenSky's daily allowance
            status, text = http(f"{site}/data/tracks/{flight}.json", timeout=20)
            if status == 200:
                try:
                    d = json.loads(text)
                except ValueError:
                    d = None
        if not (d and d.get("from") == a and d.get("to") == b and isinstance(d.get("tracks"), list)):
            d = {"flight": flight, "from": a, "to": b, "fetched": 0, "tracks": []}
        old_hand = [t for t in d["tracks"] if t.get("hand")]
        d["tracks"] = [t for t in d["tracks"] if not t.get("hand")]
        if via:                            # a path entered by hand goes first and is followed as it stands
            hand = {"day": when[0] * 1000 if when else None, "hand": True, "pts": via}
            if when:
                hand["end"] = when[1]
            if old_hand and "avoid" in old_hand[0] and all(old_hand[0].get(k) == hand.get(k) for k in ("day", "pts", "end")) and d.get("levels") == levels:
                hand["avoid"] = old_hand[0]["avoid"]
            d["tracks"].insert(0, hand)
        d["levels"] = levels
        d["source"] = "OpenSky Network; adsb.lol archive"
        files[flight] = d
        if "flown" in d and "seen" in d and time.time() - d.get("fetched", 0) < FRESH_H * 3600:
            log(f"  {flight}: keeping what OpenSky said {((time.time() - d['fetched']) / 3600):.0f} h ago")
            continue
        if not (cid and secret):
            log("  no OpenSky client id and secret in the environment")
            continue
        token = token or get_token(cid, secret)
        if not token:
            continue
        callsign = callsign or d.get("callsign")
        if not callsign:
            status, text = http(ADSBDB + flight, timeout=20)
            try:
                callsign = json.loads(text)["response"]["flightroute"]["callsign_icao"]
            except Exception:
                log(f"  {flight}: couldn't look up its callsign (HTTP {status}); using any flight on the pair")
                callsign = None
        if callsign:
            d["callsign"] = callsign
        try:
            tracks, flown, seen, pair = collect(flight, airports[a], airports[b], callsign, token)
        except Exception as e:
            log(f"  {flight}: {e!r}")
            continue
        if seen:
            d["flown"], d["seen"], d["fetched"], d["pair"] = flown, seen, int(time.time()), pair
        if tracks:
            keep = [t for t in d["tracks"] if t.get("hand") or t.get("src") == "adsb.lol"]
            got = {t["day"] for t in keep}
            d["tracks"] = keep + [t for t in tracks if t["day"] not in got]
    try:
        add_archive(files)
    except Exception as e:
        log(f"  archive: {e!r}")
    try:                                   # did each path go round the rough air? (needs numpy and pillow)
        import avoid
        coords = {a[0]: (a[3], a[4]) for a in ap["airports"]}
        avoid.add_avoid(files, coords, time.time(), log)
    except Exception as e:
        log(f"  avoid: {e!r}")
    for flight, d in files.items():
        d.setdefault("flown", [])
        json.dump(d, open(os.path.join(out_dir, flight + ".json"), "w"), separators=(",", ":"))
    # pairs: which listed flight flies each pair of airports, so the page can follow its flown paths when only
    # the airports are typed (the first listed for a pair wins)
    pairs = {}
    for f in flights:
        pairs.setdefault(f"{f[1]}-{f[2]}", f[0])
    json.dump({"flights": [f[0] for f in flights], "pairs": pairs}, open(os.path.join(out_dir, "index.json"), "w"))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
