#!/usr/bin/env python3
"""Collect the paths that followed flights flew on recent days.

    FLIGHTS_KEY=... OPENSKY_CLIENT_ID=... OPENSKY_CLIENT_SECRET=... python tools/tracks.py

Run by .github/workflows/track.yml, twice a day for every flight followed, and for one flight when the page
asks (its event says which). The list and the routes are kept sealed on the branch "state" (tools/vault.py).
The OpenSky Network (a free account's API client) says which aircraft flew the flight each day and when, and
gives a partial path. The fuller path and the flown altitudes then come from adsb.lol's public daily archive
(github.com/adsblol/globe_history_YYYY, a few GB a day, of which only the parts needed are read: jump_archive).
The page reads a looked-up flight's file straight from the branch, about 20 s after asking (stateFile in site/app.js).

The log is public, so flights are "flight 1", "flight 2" in it, never their number or airports.
"""
import calendar
import copy
import gzip
import io
import json
import math
import os
import re
import sys
import tarfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import vault  # noqa: E402

TOKEN_URL = "https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token"
API = "https://opensky-network.org/api"
ADSBDB = "https://api.adsbdb.com/v0/callsign/"
UA = "wtd-tracks/1.0"
RETRY_S = 1             # before asking OpenSky again
DAYS_BACK = 6           # how far back to look for a flight
WANT = 3                # paths to keep per flight
END_KM = 60             # the path near each airport is kept in detail this far out (cut_ends)
MIN_GAP_KM = 25         # thin the path to points at least this far apart
JUMP_TURN = 80          # a sharper turn than this (degrees) on the way means false positions (drop_jumps)
JUMP_KM = 150           # but not this near the ends of the path
JUMP_SPAN = 12          # points looked at either side of one
FRESH_H = 20            # reuse the published file if it is newer than this
ARCHIVE = "https://github.com/adsblol/globe_history_{y}/releases/download/{tag}/{name}"
ARCHIVE_API = "https://api.github.com/repos/adsblol/globe_history_{y}/releases/tags/{tag}"
ARCHIVE_KEEP = 7        # archive paths to keep per flight
OTHERS = 4              # paths of other flight numbers on the same pair (same direction) to keep as well
ARCHIVE_DAYS = 6        # archive days to read per run, side by side; the rest wait for the next run
LOOK, LOOK_STEP, LOOKERS = 96 << 10, 8 << 20, 32   # jump_archive: bytes per look, how far apart at first, looks at once
CHUNK = 4 << 20         # and how much of a folder is read in one request
STREAMING = threading.Lock()   # one archive at a time when they have to be read whole
ARCHIVE_SECONDS = 900   # stop reading archives after this long
AIRCRAFT_DB = "https://raw.githubusercontent.com/wiedehopf/tar1090-db/csv/aircraft.csv.gz"   # Mictronics' list, 9 MB: hex;registration;type;...
PLANES_KEEP = 10        # aircraft to keep per flight, one per day flown
AUTO_KEEP = 25          # flights added by a look-up: the newest this many are kept, so OpenSky's daily allowance lasts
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
        for word in (f["flight"], f.get("callsign")):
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


def get_token(client_id, secret):
    body = urllib.parse.urlencode({"grant_type": "client_credentials", "client_id": client_id, "client_secret": secret}).encode()
    status, text = http(TOKEN_URL, body, {"Content-Type": "application/x-www-form-urlencoded"})
    if status != 200:
        log(f"OpenSky login failed: HTTP {status}")
        return None
    return json.loads(text).get("access_token")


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


DEPARTURES = {}         # OpenSky's answers of this run, so flights from one airport ask once


def ask(url, auth):
    """http, once more after a moment when OpenSky is busy or stumbles, as it often does."""
    got = http(url, headers=auth)
    if got[0] in (0, 429) or got[0] >= 500:
        time.sleep(RETRY_S)
        got = http(url, headers=auth)
    return got


def departures(icao, begin, end, auth):
    k = (icao, begin, end)
    if k not in DEPARTURES:
        DEPARTURES[k] = ask(f"{API}/flights/departure?airport={icao}&begin={begin}&end={end}", auth)
    return DEPARTURES[k]


def collect(flight, frm, to, callsign, token, now=None, known=None):
    """(the newest flown paths of one flight, [{"day": ms, "pts": [[lat, lon]]}];
    when it was first and last seen on each recent day, [[takeoff, landing or None]] in seconds).
    known(seen) is called as soon as the flights are known, before OpenSky is asked for their paths."""
    now = int(now or time.time())
    auth = {"Authorization": "Bearer " + token}
    found, rows = [], []
    with ThreadPoolExecutor(DAYS_BACK) as pool:    # every day at once: OpenSky takes seconds over each
        days = list(pool.map(lambda k: departures(frm["icao"], now - (k + 1) * 86400, now - k * 86400, auth), range(DAYS_BACK)))
    for status, text in days:
        if status == 404:
            continue                       # OpenSky's way of saying "none that day"
        if status != 200:
            log(f"  {flight}: departures answered HTTP {status}")
            continue
        day = json.loads(text)
        rows += day
        if callsign:
            found += pick_flights(day, callsign, to["icao"])
    pair = not found
    mine = {(f["icao24"], f["firstSeen"]) for f in found}
    others = [f for f in pair_flights(rows, to["icao"]) if (f["icao24"], f["firstSeen"]) not in mine]
    if pair:                               # the number didn't fly lately (or isn't known): any flight on the pair
        found, others = others, []
        if found:
            log(f"  {flight}: not seen under its callsign; using {len(found)} other flights on the pair")
    others = others[:OTHERS]               # other numbers between the same airports, same direction: more routes to compare
    seen = [{"icao24": f["icao24"], "first": f["firstSeen"], "last": f.get("lastSeen")} for f in found] + \
        [{"icao24": f["icao24"], "first": f["firstSeen"], "last": f.get("lastSeen"), "other": True} for f in others]
    if known:
        known(seen)
    tracks = []
    with ThreadPoolExecutor(WANT) as pool:
        got = list(pool.map(lambda f: ask(f"{API}/tracks/all?icao24={f['icao24']}&time={f['firstSeen'] + 900}", auth), found[:WANT]))
    for f, (status, text) in zip(found, got):
        if status != 200:
            log(f"  {flight}: a track answered HTTP {status}")
            continue
        pts = thin_path(json.loads(text).get("path"))
        if len(pts) >= 8:
            tracks.append({"day": f["firstSeen"] * 1000, "pts": pts})
    log(f"  {flight}: {len(found)} recent flights seen, {len(tracks)} paths kept")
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


class Parts:
    """An archive's parts as one long file, read a piece at a time (range requests, over connections kept open)."""

    def __init__(self, urls, deadline):
        self.deadline, self.own, self.parts, self.size, self.got = deadline, threading.local(), [], 0, 0
        for url in urls:                   # the address each one leads to (good for an hour), and its size
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Range": "bytes=0-0"})
            with urllib.request.urlopen(req, timeout=20) as r:
                n = int(r.headers["Content-Range"].rsplit("/", 1)[1])
                self.parts.append((self.size, n, r.url))
                self.size += n

    def piece(self, url, a, n):
        import http.client
        u = urllib.parse.urlsplit(url)
        for last in (False, True):
            if time.time() > self.deadline:
                raise TimeoutError("out of time")
            c = getattr(self.own, "c", None)
            try:
                if not c:
                    c = self.own.c = http.client.HTTPSConnection(u.netloc, timeout=15)
                    proxy = urllib.request.getproxies().get("https")
                    if proxy:
                        p = urllib.parse.urlsplit(proxy)
                        c = self.own.c = http.client.HTTPSConnection(p.hostname, p.port, timeout=15)
                        c.set_tunnel(u.netloc)
                c.request("GET", f"{u.path}?{u.query}", headers={"User-Agent": UA, "Range": f"bytes={a}-{a + n - 1}"})
                r = c.getresponse()
                body = r.read()
                if r.status != 206 or len(body) != n:
                    raise OSError(f"HTTP {r.status}")
                self.got += n
                return body
            except Exception:
                self.own.c = None
                if last:
                    raise

    def read(self, at, n):
        out = b""
        for start, size, url in self.parts:
            a, b = max(at, start), min(at + n, start + size)
            if a < b:
                out += self.piece(url, a - start, b - a)
        return out


def tar_heads(body, at):
    """The files that start in this piece of a tar: [(where, folder, name, size)]. at: where the piece itself starts."""
    out, i = [], body.find(b"ustar")
    while i >= 0:
        h = body[i - 257:i + 255] if i >= 257 and (at + i - 257) % 512 == 0 else b""
        if len(h) == 512:
            try:                           # a real header's checksum fits
                if int(h[148:156].strip(b" \0"), 8) == sum(h[:148]) + 256 + sum(h[156:]):
                    path = h[:100].rstrip(b"\0").decode().rstrip("/").split("/")
                    out.append((at + i - 257, path[-2] if len(path) > 1 else "", path[-1], int(h[124:136].strip(b" \0") or b"0", 8)))
            except ValueError:
                pass
        i = body.find(b"ustar", i + 5)
    return out


def jump_archive(src, wanted, pool):
    """{icao24: the trace file's bytes}, from about a hundredth of the archive. It has no index, but its files stand in
    256 folders by the last two digits of the aircraft's code, each in one piece and in no fixed order: short looks all
    over it, closer and closer, show where each folder is, and only the folders needed are read."""
    need, marks, step, out = {h[-2:] for h in wanted}, {}, LOOK_STEP, {}
    looked = set()

    def look(at):
        return tar_heads(src.read(at, min(LOOK, src.size - at)), at)
    while True:
        spots = [a for a in range(0, src.size, step) if a not in looked]
        looked.update(spots)
        for heads in pool.map(look, spots):
            marks.update({h[0]: h[1] for h in heads})
        if need <= set(marks.values()):
            break
        step //= 2
        if step < LOOK:
            raise LookupError("a folder wasn't found")
    order = sorted(marks)

    def folder(xx):
        mine = [i for i, at in enumerate(order) if marks[at] == xx]
        a, b = order[max(0, mine[0] - 1)], order[mine[-1] + 1] if mine[-1] + 1 < len(order) else src.size
        return a, b
    spans = {xx: folder(xx) for xx in need}
    bits = [(xx, at, min(CHUNK, b - at)) for xx, (a, b) in spans.items() for at in range(a, b, CHUNK)]
    got = dict(zip(((xx, at) for xx, at, _ in bits), pool.map(lambda t: src.read(t[1], t[2]), bits)))
    for xx, (a, b) in spans.items():
        body = b"".join(got[xx, at] for at in range(a, b, CHUNK))
        for at, _, name, size in tar_heads(body, a):
            h = name[11:-5]
            if h in wanted and name == f"trace_full_{h}.json":
                raw = body[at - a + 512:at - a + 512 + size]
                out[h] = raw if len(raw) == size else src.read(at + 512, size)
    return out


def stream_archive(src, wanted):
    """The same by reading the archive from its start until every aircraft was met."""
    names, out = {f"trace_full_{h}.json": h for h in wanted}, {}
    with tarfile.open(fileobj=io.BufferedReader(src, 1 << 20), mode="r|*") as tar:
        for m in tar:
            h = names.get(os.path.basename(m.name))
            if h and m.isfile():
                out[h] = tar.extractfile(m).read()
                if len(out) == len(names):
                    break
    return out


def read_archive(day, wanted, deadline):
    """{icao24: trace rows as [unix time, lat, lon, altitude ft or "ground" or None]} for
    the wanted aircraft on one UTC day. None if the day isn't published or reading failed."""
    urls = archive_parts(day)
    if not urls:
        log(f"  archive {day}: not published yet")
        return None
    wanted, out, t0, src = {h.lower() for h in wanted}, {}, time.time(), None
    try:
        with ThreadPoolExecutor(LOOKERS) as pool:
            src = Parts(urls, deadline)
            files = jump_archive(src, wanted, pool)
    except Exception as e:
        log(f"  archive {day}: can't jump about in it ({type(e).__name__}), reading it from the start")
        try:
            with STREAMING:
                src = Chain(urls, deadline)
                files = stream_archive(src, wanted)
        except Exception as e:
            log(f"  archive {day}: stopped after {src.got / 1e9:.1f} GB: {type(e).__name__}")
            return None
    for h, raw in files.items():
        try:
            j = json.loads(gzip.decompress(raw) if raw[:2] == b"\x1f\x8b" else raw)
        except ValueError:
            continue
        at = float(j.get("timestamp") or 0)
        out[h] = [[at + r[0], r[1], r[2], r[3]] for r in j.get("trace", []) if len(r) >= 4]
        AIRCRAFT[h] = " ".join(str(x) for x in (j.get("t"), j.get("r")) if x)   # type and registration
    log(f"  archive {day}: read {src.got / 1e6:.0f} MB in {time.time() - t0:.1f} s, found {len(out)} of {len(wanted)} aircraft")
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


def cut_ends(rows, first, last):
    """The first and last 60 km of the flight in detail, for the Airports sheet's drawing from above:
    ([[lat, lon]] out, [[lat, lon]] in), a point every kilometre or so. Empty where receivers didn't see it low
    (under 6,000 ft), as the path's own end is then not the airport."""
    end = (last or first + 20 * 3600) + 900
    air = sorted((r for r in rows if first - 900 <= r[0] <= end and r[1] is not None and r[2] is not None
                  and isinstance(r[3], (int, float))), key=lambda r: r[0])
    if last is None:                       # as cut_trace: stop before the aircraft's next flight
        for i in range(1, len(air)):
            if air[i][0] - air[i - 1][0] > 3 * 3600 and air[i - 1][0] - first > 2 * 3600:
                air = air[:i]
                break

    def near(rs):                          # from the airport outwards
        out = []
        if rs and rs[0][3] < 6000:
            for r in rs:
                q = [round(r[1], 3), round(r[2], 3)]
                if km([rs[0][1], rs[0][2]], q) > END_KM:
                    break
                if not out or km(out[-1], q) >= 1:
                    out.append(q)
        return out if len(out) > 4 else []
    return near(air), near(air[::-1])[::-1]


def utc_day(t):
    return time.strftime("%Y.%m.%d", time.gmtime(t))


def archive_jobs(files, now):
    """What the archive should be read for: ([(first seen, flight, its row of "seen", its days)] newest first, the days
    to read now). No more flights than are kept, and a few to spare: a busy pair has a dozen a day."""
    jobs = []
    for name, d in files.items():
        room = {False: ARCHIVE_KEEP + 2, True: OTHERS + 2}
        have = {t["day"] for t in d.get("tracks", []) if t.get("src") == "adsb.lol"}
        for s in sorted(d.get("seen") or [], key=lambda s: -s["first"]):
            if s["first"] in (d.get("no_archive") or []) or now - s["first"] > 9 * 86400 or not room[bool(s.get("other"))]:
                continue
            if s["first"] * 1000 in have:
                room[bool(s.get("other"))] -= 1
                continue
            days = sorted({utc_day(s["first"]), utc_day(s.get("last") or s["first"])})
            if all(now - calendar.timegm(time.strptime(x, "%Y.%m.%d")) > 86400 for x in days):   # a day must be over
                jobs.append((s["first"], name, s, days))
                room[bool(s.get("other"))] -= 1
    jobs.sort(key=lambda j: -j[0])
    chosen = []
    for j in jobs:
        if len(set(chosen) | set(j[3])) <= ARCHIVE_DAYS:
            chosen = sorted(set(chosen) | set(j[3]))
    return jobs, chosen


def read_days(files, now, reader=read_archive):
    """(the jobs, {day: what the archive has of their aircraft})."""
    deadline, traces = now + ARCHIVE_SECONDS, {}
    jobs, chosen = archive_jobs(files, now)
    if chosen:
        with ThreadPoolExecutor(len(chosen)) as pool:
            traces = dict(zip(chosen, pool.map(lambda day: reader(day, {j[2]["icao24"] for j in jobs if day in j[3]}, deadline), chosen)))
    return jobs, traces


def add_archive(files, now=None, reader=read_archive, read=None):
    """Fill in archive paths for flights OpenSky saw. files is {flight: its dict}, changed
    in place. Newest days first, ARCHIVE_DAYS days per run. read: what read_days gave, if it was read already."""
    jobs, traces = read or read_days(files, now or time.time(), reader)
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
        for key, near in zip(("out", "in"), cut_ends(rows, s["first"], s.get("last"))):
            if near:
                d["tracks"][-1][key] = near
        if s.get("other"):
            d["tracks"][-1]["other"] = True    # another flight number on the same pair
        if AIRCRAFT.get(s["icao24"].lower()):
            d["tracks"][-1]["ac"] = AIRCRAFT[s["icao24"].lower()]
        log(f"  {name}: archive path of {utc_day(s['first'])}: {len(pts)} points")
    for d in files.values():               # by hand first, then the archive's newest, then OpenSky's
        tr = d.get("tracks", [])
        arch = sorted((t for t in tr if t.get("src") == "adsb.lol" and not t.get("other")), key=lambda t: -t["day"])[:ARCHIVE_KEEP] + \
            sorted((t for t in tr if t.get("src") == "adsb.lol" and t.get("other")), key=lambda t: -t["day"])[:OTHERS]
        d["tracks"] = [t for t in tr if t.get("hand")] + arch + [t for t in tr if not t.get("hand") and t.get("src") != "adsb.lol"]


def read_aircraft(wanted):
    """{icao24: "B77W B-KPI"} for the wanted aircraft, from the public aircraft list."""
    out = {}
    with urllib.request.urlopen(urllib.request.Request(AIRCRAFT_DB, headers={"User-Agent": UA}), timeout=60) as r:
        for line in gzip.GzipFile(fileobj=r):
            p = line.decode("utf-8", "replace").rstrip("\n").split(";")
            if p[0].lower() in wanted and len(p) > 2 and p[2]:
                out[p[0].lower()] = f"{p[2]} {p[1]}".strip()
                if len(out) == len(wanted):
                    break
    return out


def add_planes(files, reader=None):
    """Which aircraft flew each flight on recent days: d["planes"] = [[day ms, "B77W B-KPI"]], newest first.
    Flights of other numbers on the pair don't count."""
    new = {}
    for name, d in files.items():
        have = {p[0] for p in d.get("planes") or []}
        new[name] = [] if d.get("pair") else [s for s in d.get("seen") or [] if s["first"] * 1000 not in have and not s.get("other")]
    ask = {s["icao24"].lower() for rows in new.values() for s in rows} - set(AIRCRAFT)
    if ask:
        AIRCRAFT.update((reader or read_aircraft)(ask))
    for name, rows in new.items():
        got = [[s["first"] * 1000, AIRCRAFT[s["icao24"].lower()]] for s in rows if AIRCRAFT.get(s["icao24"].lower())]
        if got:
            files[name]["planes"] = sorted((files[name].get("planes") or []) + got, key=lambda p: -p[0])[:PLANES_KEEP]
    log(f"  aircraft: {sum(len(r) for r in new.values())} flights to look up, {len(ask)} not known from the archive")


def asked(event):
    """The flight a run was started for: {flight, from, to, callsign, via, levels, flown} from the page's
    workflow_dispatch or a repository_dispatch, or None for a scheduled run."""
    q = event.get("inputs") or event.get("client_payload") or {}
    return q if q.get("flight") else None


def add(flights, q, codes):
    """Put a looked-up flight on the list: "added", "listed" (already there), "route" (the number is followed on
    another pair of airports) or "bad". Only the newest AUTO_KEEP looked-up flights stay; returns (what, dropped)."""
    flight, frm, to, callsign = (str(q.get(k) or "").replace(" ", "").upper() for k in ("flight", "from", "to", "callsign"))
    if not FLIGHT_RE.match(flight) or frm not in codes or to not in codes or frm == to:
        return "bad", []
    old = next((f for f in flights if f["flight"] == flight), None)
    if old:
        return ("listed" if (old["from"], old["to"]) == (frm, to) else "route"), []
    f = {"flight": flight, "from": frm, "to": to, "auto": True}
    if re.match(r"^[A-Z]{3}[0-9]{1,4}[A-Z]{0,2}$", callsign):
        f["callsign"] = callsign
    flights.append(f)
    auto = [x for x in flights if x.get("auto")]
    gone = auto[:max(0, len(auto) - AUTO_KEEP)]
    flights[:] = [x for x in flights if x not in gone]
    return "added", gone


def by_hand(d, q):
    """A path given with the request ("via": [[lat, lon]], "levels": [[share, flight level]], "flown": [takeoff,
    landing] in seconds), for a flight the free networks can't see. It goes first and is followed as it stands."""
    if q.get("levels"):
        d["levels"] = [[float(a), int(fl)] for a, fl in q["levels"]]
    if q.get("via"):
        when = q.get("flown")
        t = {"day": int(when[0]) * 1000 if when else None, "hand": True, "pts": [[round(float(a), 2), round(float(b), 2)] for a, b in q["via"]]}
        if when:
            t["end"] = int(when[1])
        d["tracks"] = [t] + [x for x in d["tracks"] if not x.get("hand")]


def fetch(flights, routes, airports, login=None):
    """Bring the routes of these flights up to date, in place. routes is {flight number: its file}; login a future of
    OpenSky's token, if it was asked for already."""
    cid, secret, token = os.environ.get("OPENSKY_CLIENT_ID"), os.environ.get("OPENSKY_CLIENT_SECRET"), None
    early, pool = [], ThreadPoolExecutor(1)    # one flight, someone waiting: the archive is read while OpenSky looks for the paths

    def known(seen):
        if len(flights) == 1 and seen:
            early.append(pool.submit(read_days, {flight: {**d, "seen": seen}}, time.time()))
    for f in flights:
        flight, d = f["flight"], routes[f["flight"]]
        if "flown" in d and "seen" in d and time.time() - d.get("fetched", 0) < FRESH_H * 3600:
            log(f"  {flight}: keeping what OpenSky said {((time.time() - d['fetched']) / 3600):.0f} h ago")
            continue
        if not (cid and secret):
            log("  no OpenSky client id and secret in the environment")
            continue
        token = token or (login.result() if login else None) or get_token(cid, secret)
        if not token:
            continue
        callsign = f.get("callsign") or d.get("callsign")
        if not callsign:
            status, text = http(ADSBDB + flight, timeout=20)
            try:
                callsign = json.loads(text)["response"]["flightroute"]["callsign_icao"]
            except Exception:
                log(f"  {flight}: couldn't look up its callsign (HTTP {status}); using any flight on the pair")
                callsign = None
        if callsign:
            d["callsign"] = callsign
            hide([{**f, "callsign": callsign}])
        try:
            tracks, flown, seen, pair = collect(flight, airports[f["from"]], airports[f["to"]], callsign, token, known=known)
        except Exception as e:
            log(f"  {flight}: {type(e).__name__}")
            continue
        if seen:
            d["flown"], d["seen"], d["fetched"], d["pair"] = flown, seen, int(time.time()), pair
        if tracks:
            keep = [t for t in d["tracks"] if t.get("hand") or t.get("src") == "adsb.lol"]
            got = {t["day"] for t in keep}
            d["tracks"] = keep + [t for t in tracks if t["day"] not in got]
    try:
        add_archive(routes, read=early[0].result() if early else None)
    except Exception as e:
        log(f"  archive: {type(e).__name__}")
    try:
        add_planes(routes)
    except Exception as e:
        log(f"  aircraft: {type(e).__name__}")


def blank(f):
    return {"flight": f["flight"], "from": f["from"], "to": f["to"], "fetched": 0, "tracks": [], "levels": [], "flown": [], "source": "OpenSky Network; adsb.lol archive"}


def main():
    secret = os.environ.get("FLIGHTS_KEY")
    if not secret:
        raise SystemExit("No FLIGHTS_KEY (or OPENSKY_CLIENT_SECRET) among the repository's secrets, so the list of flights can't be kept.")
    here = os.path.dirname(os.path.abspath(__file__))
    ap = json.load(open(os.path.join(here, "..", "site", "airports.json"), encoding="utf-8"))["airports"]
    airports, coords = {a[0]: {"code": a[0], "icao": a[1]} for a in ap}, {a[0]: (a[3], a[4]) for a in ap}
    path = os.environ.get("GITHUB_EVENT_PATH")
    q = asked(json.load(open(path, encoding="utf-8"))) if path and os.path.exists(path) else None
    if q:
        hide([{k: str(q.get(k) or "").replace(" ", "").upper() for k in ("flight", "callsign")}])
    cid, csec, login = os.environ.get("OPENSKY_CLIENT_ID"), os.environ.get("OPENSKY_CLIENT_SECRET"), None
    if q and cid and csec:                 # someone is waiting: log in while the list comes
        login = ThreadPoolExecutor(1).submit(get_token, cid, csec)
    sha, files = vault.pull()
    v = vault.Vault(secret, files)
    if v.lost:
        log("::warning title=Flights::The saved list doesn't open with this secret (has it changed?), so it starts again. The routes stay.")
    todo, what, gone = v.flights, None, []
    if q:
        what, gone = add(v.flights, q, airports)
        if what in ("bad", "route"):
            raise SystemExit("That number is already followed on another pair of airports." if what == "route" else "That doesn't look like a flight.")
        todo = [f for f in v.flights if f["flight"] == str(q["flight"]).replace(" ", "").upper()]
    hide(v.flights)
    routes = {f["flight"]: v.get(f["flight"]) or blank(f) for f in todo if f["from"] in airports and f["to"] in airports}
    todo = [f for f in todo if f["flight"] in routes]
    before = copy.deepcopy(routes)
    if q:
        by_hand(routes[todo[0]["flight"]], q)
    fetch(todo, routes, airports, login)
    for d in routes.values():              # saved paths too
        for t in d["tracks"]:
            if not t.get("hand"):
                t["pts"] = drop_jumps(t["pts"])
    try:                                   # did each path go round the rough air? (needs numpy and pillow; a look-up leaves it to the next scheduled run)
        if not q:
            import avoid
            avoid.add_avoid(routes, coords, time.time(), log)
    except Exception as e:
        log(f"  avoid: {type(e).__name__}")
    for _ in range(5):                     # save: again on top of the newest state if another run saved meanwhile
        for f in gone:
            v.drop(f)
        for f in todo:
            v.put(f["flight"], routes[f["flight"]])
        v.save_list()
        if vault.push(v.files, sha):
            break
        sha, files = vault.pull()
        v = vault.Vault(secret, files)
        if q:
            gone = add(v.flights, q, airports)[1]
    else:
        raise SystemExit("The routes couldn't be saved to the state branch.")
    n = sum(len(d["tracks"]) for d in routes.values())
    log(f"::notice title=Past routes::{len(todo)} of {len(v.flights)} flights looked at, {n} paths kept" + (f"; {what}" if what else ""))
    if os.environ.get("GITHUB_OUTPUT"):    # a new deploy only when the site would show something new
        with open(os.environ["GITHUB_OUTPUT"], "a") as f:
            f.write(f"changed={'true' if q or sha is None or routes != before else 'false'}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
