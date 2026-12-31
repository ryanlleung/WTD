#!/usr/bin/env python3
"""Flights and paths from the OpenSky Network, beside adsb.lol's.

WTD dropped it on 30 December 2026; the next day Ryan asked for it back "for now", for his own research. Its terms allow research
and non-commercial use, no passing on, and want a written licence for a live product. So it is asked only about flights somebody
follows and adsb.lol has no good path of, and what it says stays in their sealed files (tools/vault.py). Before WTD is a product:
set ON to False here and OPENSKY in site/app.js; at its next run tools/tracks.py takes what it gave out of the saved files.

Its own paths are thin (of 50 long flights both had, 19 could be followed, 48 of adsb.lol's), so OpenSky mostly says which aircraft
flew and when, and the path is cut out of adsb.lol's archive (read_archive), as before 30 December.

An account has 4,000 credits a day for lists of departures and as many for paths; each request about a past day costs 30.
"""
import gzip
import json
import math
import os
import threading
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

ON = True
SRC = "OpenSky"
API = "https://opensky-network.org/api"
TOKEN_URL = "https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token"
DAYS, AGAIN = 6, 2      # how many days back to look for a flight, and once it was looked for before
KEEP_S = 10 * 86400     # how long its paths are kept
PATHS = 3               # paths to ask for, per flight
OTHERS = 2              # and of other numbers on the pair, when its own number wasn't seen
STEP_KM = 25            # points kept at least this far apart
RETRY_S = 1
LOOK, LOOK_STEP, LOOKERS = 96 << 10, 8 << 20, 32   # jump_archive: bytes per look, how far apart at first, looks at once
CHUNK = 4 << 20         # and how much of a folder is read in one request
ARCHIVE_S = 300         # stop reading an archive after this long
UA = "wtd-tracks/2.0"
MIN_GAP_KM = STEP_KM


class OpenSky:
    """One run's questions. http: tools/tracks.py's; who: the account's client id and secret."""

    def __init__(self, http, who=None, log=print):
        self.http, self.log, self.seen, self.left, self.auth = http, log, {}, {}, None
        cid, secret = who or (os.environ.get("OPENSKY_CLIENT_ID"), os.environ.get("OPENSKY_CLIENT_SECRET"))
        if not (ON and cid and secret):
            return
        body = urllib.parse.urlencode({"grant_type": "client_credentials", "client_id": cid, "client_secret": secret}).encode()
        for _ in range(2):
            status, text = http(TOKEN_URL, data=body, headers={"Content-Type": "application/x-www-form-urlencoded"})
            if status == 200:
                self.auth = {"Authorization": "Bearer " + json.loads(text)["access_token"]}
                return
            time.sleep(RETRY_S)
        log(f"  OpenSky login failed: HTTP {status}")

    def ask(self, path):
        for last in (False, True):         # it is often busy or stumbles once
            status, text = self.http(API + path, headers=self.auth)
            if last or not (status in (0, 429) or status >= 500):
                break
            time.sleep(RETRY_S)
        return json.loads(text) if status == 200 else [] if status == 404 else None

    def departures(self, icao, begin, end):
        """Every flight it saw leave an airport, or None when it didn't answer. Flights from one airport ask once a run."""
        k = (icao, begin, end)
        if k not in self.seen:
            self.seen[k] = self.ask(f"/flights/departure?airport={icao}&begin={begin}&end={end}")
        return self.seen[k]

    def path(self, f):
        """[[lat, lon]] of one of those flights, thinned; [] when it has none."""
        got = self.ask(f"/tracks/all?icao24={f['icao24']}&time={f['firstSeen'] + 900}")
        return thin((got or {}).get("path") if isinstance(got, dict) else None)


def km(a, b):
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 12742 * math.asin(min(1, math.sqrt(h)))


def thin(path):
    """[[time, lat, lon, altitude, heading, on the ground]] as [[lat, lon]] in the air."""
    pts = []
    for p in path or []:
        if len(p) < 6 or p[1] is None or p[2] is None or p[5]:
            continue
        q = [round(p[1], 2), round(p[2], 2)]
        if not pts or km(pts[-1], q) >= STEP_KM:
            pts.append(q)
    return pts


# ---------- adsb.lol's daily archive, by aircraft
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


def read_archive(day, wanted, parts, log=print):
    """{aircraft: [[unix time, lat, lon, altitude in ft or "ground"]]} of one UTC day, or {} when it isn't out or can't be read.
    parts: archive_parts in tools/tracks.py."""
    urls, wanted, out = parts(day), {h.lower() for h in wanted}, {}
    if not urls:
        return out
    try:
        with ThreadPoolExecutor(LOOKERS) as pool:
            files = jump_archive(Parts(urls, time.time() + ARCHIVE_S), wanted, pool)
    except Exception as e:
        log(f"  archive {day}: {type(e).__name__}")
        return out
    for h, raw in files.items():
        try:
            j = json.loads(gzip.decompress(raw) if raw[:2] == b"\x1f\x8b" else raw)
        except ValueError:
            continue
        at = float(j.get("timestamp") or 0)
        out[h] = [[at + r[0], r[1], r[2], r[3]] for r in j.get("trace", []) if len(r) >= 4]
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


def call(f):
    return (f.get("callsign") or "").strip().upper()


def find(sky, to, calls, frm, now, days=DAYS):
    """(this number's flights, others on the pair), newest first, of today and the days before. frm, to: ICAO codes; calls: the
    callsigns that mean this number."""
    midnight, own, rest = int(now) // 86400 * 86400, [], []
    for k in range(days):
        for f in sky.departures(frm, midnight - k * 86400, min(int(now), midnight - (k - 1) * 86400) - 1) or []:
            if call(f) in calls and f.get("estArrivalAirport") in (None, "", to):
                own.append(f)
            elif f.get("estArrivalAirport") == to and call(f):
                rest.append(f)
    new = lambda f: -f["firstSeen"]
    return sorted(own, key=new), sorted(rest, key=new)


def add(d, sky, frm, to, calls, now, parts, tidy=lambda pts: pts, reader=None):
    """Add what it saw of one flight to its file, in place: paths (src OpenSky) and times. False if it couldn't be asked."""
    if not sky.auth:
        return False
    own, rest = find(sky, to, calls, frm, now, AGAIN if d.get("sky") else DAYS)
    have = [t["day"] / 1000 for t in d["tracks"] if not t.get("hand")]
    new = [(f, other) for f, other in [(f, False) for f in own[:PATHS]] + ([(f, True) for f in rest[:OTHERS]] if not own else [])
           if all(abs(f["firstSeen"] - t) > 3600 for t in have)]
    days = {}
    for f, _ in new:
        for t in (f["firstSeen"], f.get("lastSeen") or f["firstSeen"]):
            days.setdefault(time.strftime("%Y.%m.%d", time.gmtime(t)), set()).add(f["icao24"].lower())
    traces = [(reader or read_archive)(day, hexes, parts, sky.log) for day, hexes in sorted(days.items())]
    for f, other in new:
        pts, prof = cut_trace([r for t in traces for r in t.get(f["icao24"].lower(), [])], f["firstSeen"], f.get("lastSeen"))
        if len(pts) < 8:                   # today's flights aren't in the archive yet
            pts, prof = sky.path(f), []
        pts = tidy(pts)
        if len(pts) >= 8:
            d["tracks"].append({"day": f["firstSeen"] * 1000, "src": SRC, "pts": pts, **({"prof": prof} if prof else {}), **({"other": True} if other else {})})
    for f in own:
        if all(abs(f["firstSeen"] - t[0]) > 6 * 3600 for t in d["flown"]):
            d["flown"].append([f["firstSeen"], f.get("lastSeen") if f.get("estArrivalAirport") == to else None])
    d["flown"].sort(key=lambda t: -t[0])
    d["sky"] = int(now)
    return True


def drop(d, now):
    """Take its paths out of a flight's file, in place: those too old, or all once it is switched off."""
    d["tracks"] = [t for t in d["tracks"] if t.get("src") != SRC or ON and now - t["day"] / 1000 < KEEP_S]
    if not ON:
        d.pop("sky", None)
