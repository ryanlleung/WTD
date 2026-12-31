#!/usr/bin/env python3
"""Flights and paths from the OpenSky Network, beside adsb.lol's.

Only tools/opensky_compare.py uses it so far, to see what WTD lost when it dropped it on 30 December 2026. Its terms want a
written licence for a live product.

An account has 4,000 credits a day for lists of departures and as many for paths; each request about a past day costs 30.
"""
import json
import math
import os
import time
import urllib.parse

ON = True
SRC = "OpenSky"
API = "https://opensky-network.org/api"
TOKEN_URL = "https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token"
DAYS = 6                # how far back to look for a flight
PATHS = 3               # paths to ask for, per flight
OTHERS = 2              # and of other numbers on the pair, when its own number wasn't seen
STEP_KM = 25            # points kept at least this far apart
RETRY_S = 1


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


def call(f):
    return (f.get("callsign") or "").strip().upper()


def find(sky, to, calls, frm, now):
    """(this number's flights, others on the pair), newest first, of the last DAYS whole days. frm, to: ICAO codes; calls: the
    callsigns that mean this number."""
    midnight, own, rest = int(now) // 86400 * 86400, [], []
    for k in range(DAYS):
        for f in sky.departures(frm, midnight - k * 86400, min(int(now), midnight - (k - 1) * 86400) - 1) or []:
            if call(f) in calls and f.get("estArrivalAirport") in (None, "", to):
                own.append(f)
            elif f.get("estArrivalAirport") == to and call(f):
                rest.append(f)
    new = lambda f: -f["firstSeen"]
    return sorted(own, key=new), sorted(rest, key=new)


def add(d, sky, frm, to, calls, now, tidy=lambda pts: pts):
    """Add what it saw of one flight to its file, in place: paths (src OpenSky) and times. True if it was asked."""
    if not sky.auth:
        return False
    own, rest = find(sky, to, calls, frm, now)
    d["tracks"] = [t for t in d["tracks"] if t.get("src") != SRC]
    for f, other in [(f, False) for f in own[:PATHS]] + ([(f, True) for f in rest[:OTHERS]] if not own else []):
        pts = tidy(sky.path(f))
        if len(pts) >= 8:
            d["tracks"].append({"day": f["firstSeen"] * 1000, "src": SRC, "pts": pts, **({"other": True} if other else {})})
    have = [t[0] for t in d["flown"]]
    for f in own:
        if all(abs(f["firstSeen"] - t) > 6 * 3600 for t in have):
            d["flown"].append([f["firstSeen"], f.get("lastSeen") if f.get("estArrivalAirport") == to else None])
    d["flown"].sort(key=lambda t: -t[0])
    d["sky"] = int(now)
    return True
