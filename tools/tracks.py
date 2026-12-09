#!/usr/bin/env python3
"""Collect the paths that listed flights flew on recent days, from the OpenSky Network.

    OPENSKY_CLIENT_ID=... OPENSKY_CLIENT_SECRET=... python tools/tracks.py flights.txt OUT_DIR

Writes OUT_DIR/<FLIGHT>.json for each flight in the list, for the page to draw and to
read the forecast along. Needs a free OpenSky account's API client. Standard library
only. It never raises on a network problem: it prints what happened and moves on, so
the forecast still deploys.
"""
import json
import math
import os
import sys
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
    """[(flight, from, to, callsign or None, via)] from the lines of flights.txt. via is
    the hand-entered path, [[lat, lon]], from the words after VIA; [] if there is none."""
    out = []
    for line in text.splitlines():
        w = line.split("#")[0].upper().split()
        via = []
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
            out.append((w[0], w[1], w[2], w[3] if len(w) > 3 else None, via))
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
    found = []
    for k in range(DAYS_BACK):
        end = now - k * 86400
        status, text = http(f"{API}/flights/departure?airport={frm['icao']}&begin={end - 86400}&end={end}", headers=auth)
        if status == 404:
            continue                       # OpenSky's way of saying "none that day"
        if status != 200:
            log(f"  {flight}: departures from {frm['icao']} answered HTTP {status}: {text[:160]}")
            break
        found += pick_flights(json.loads(text), callsign, to["icao"])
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
    return tracks, flown_times(found, to["icao"])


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
    token = None
    for flight, a, b, callsign, via in flights:
        if a not in airports or b not in airports:
            log(f"  {flight}: unknown airport in {a} {b}; skipped")
            continue
        path = os.path.join(out_dir, flight + ".json")
        old = None
        if site:                           # what the site already has, to save OpenSky's daily allowance
            status, text = http(f"{site}/data/tracks/{flight}.json", timeout=20)
            if status == 200:
                try:
                    old = json.loads(text)
                except ValueError:
                    old = None
        same = old and old.get("from") == a and old.get("to") == b
        if via:                            # a path entered by hand goes first and is followed as it stands
            hand = [{"day": None, "hand": True, "pts": via}]
            rest = [t for t in (old.get("tracks") or []) if not t.get("hand")] if same else []
            old = {"flight": flight, "from": a, "to": b, "fetched": 0, "tracks": hand + rest}
            same = True
        if same and not via and old.get("tracks") and "flown" in old and time.time() - old.get("fetched", 0) < FRESH_H * 3600:
            log(f"  {flight}: keeping the {len(old['tracks'])} paths fetched {((time.time() - old['fetched']) / 3600):.0f} h ago")
            json.dump(old, open(path, "w"), separators=(",", ":"))
            continue
        tracks, flown = None, None
        if cid and secret:
            token = token or get_token(cid, secret)
            if token:
                if not callsign:
                    status, text = http(ADSBDB + flight, timeout=20)
                    try:
                        callsign = json.loads(text)["response"]["flightroute"]["callsign_icao"]
                    except Exception:
                        log(f"  {flight}: couldn't look up its callsign (HTTP {status}); add it as a fourth word in the list")
                if callsign:
                    try:
                        tracks, flown = collect(flight, airports[a], airports[b], callsign, token)
                    except Exception as e:
                        log(f"  {flight}: {e!r}")
        else:
            log("  no OpenSky client id and secret in the environment")
        if not tracks and same and old.get("tracks"):
            log(f"  {flight}: nothing new, keeping the older paths")
            if flown:
                old["flown"] = flown
            json.dump(old, open(path, "w"), separators=(",", ":"))
        else:
            hand = [t for t in (old or {}).get("tracks", []) if t.get("hand")] if same else []
            json.dump({"flight": flight, "from": a, "to": b, "callsign": callsign, "fetched": int(time.time()),
                       "source": "OpenSky Network", "tracks": hand + (tracks or []),
                       "flown": flown or (old or {}).get("flown", []) if same else flown or []}, open(path, "w"), separators=(",", ":"))
    json.dump({"flights": [f[0] for f in flights]}, open(os.path.join(out_dir, "index.json"), "w"))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
