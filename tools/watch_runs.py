"""Starts the forecast workflow when the site could show something newer.

.github/workflows/watch.yml runs this about once an hour. It asks for a refresh (repository_dispatch "refresh") when the
site's warnings and reports are over LISTS_OLD minutes old, or when NOAA has a newer or fuller forecast run than the site.
NOAA's images for a run come out over several hours, the last (the storm cover at F48) about 4 h 45 min after the run's own
time (04:47, 10:47, 16:48 and 22:49 UTC on 21 Dec 2026): if that moment is within WAIT minutes this stays and looks every few
minutes until the site has caught up, otherwise it ends in seconds.

    python tools/watch_runs.py --site https://<owner>.github.io/<repo>/ --repo owner/repo [--minutes 100]
Needs GITHUB_TOKEN in the environment to send the dispatches. --once looks one time and exits (0 = the site is behind).
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.request
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import gtg_route as g  # noqa: E402  (stdlib only at import)

READY = timedelta(hours=4, minutes=35)      # the earliest a run has been complete after its own time
WAIT = 55                                   # minutes before that moment it is worth staying for: the next look is an hour away
LISTS_OLD = 50                              # minutes; the page calls a warnings list over 2 hours old unknown


def newest_complete(now: datetime, exists=g.http_exists) -> datetime | None:
    """The newest NOAA run (of the last day) whose final storm image is out."""
    c = now.replace(minute=0, second=0, microsecond=0)
    c -= timedelta(hours=c.hour % 6)
    for k in range(4):
        run = c - timedelta(hours=6 * k)
        if exists(g.wafs_url(run, list(g.WAFS_HOURS)[-1], g.WAFS_CB)):
            return run
    return None


def site_json(site: str, path: str) -> dict | None:
    try:
        with urllib.request.urlopen(site.rstrip("/") + f"/data/{path}?t={int(time.time())}", timeout=30) as r:
            return json.load(r)
    except Exception:
        return None


def lists_age(sigmets: dict | None, now: datetime) -> float:
    """Minutes since the site's warnings were fetched (0 when the site doesn't answer)."""
    return max(0, now.timestamp() - sigmets["fetched"]) / 60 if sigmets and sigmets.get("fetched") else 0


def lacking(index: dict | None, noaa: datetime | None) -> int:
    """How many times of the published copy could be better: from an older run than `noaa`, which reaches them, or without
    their storm cover. A copy made while a run was still coming out has some of each."""
    if noaa is None:
        return 0
    if not index or not index.get("times"):
        return 1
    n, at = 0, lambda x: datetime.fromisoformat(x.replace("Z", "+00:00"))
    for t in index["times"]:
        hours = (at(t["utc"]) - noaa).total_seconds() / 3600
        n += hours in g.WAFS_HOURS and (g.parse_run(t["run"]) < noaa or not t.get("storms"))
    last = max(at(t["utc"]) for t in index["times"])      # and the hours past the copy's end
    return n + (last < noaa + timedelta(hours=g.WAFS_HOURS[-1]))


def due(now: datetime, noaa: datetime | None) -> float:
    """Minutes until the run after `noaa` should be complete (negative: late)."""
    return ((noaa or now) + timedelta(hours=6) + READY - now).total_seconds() / 60


def dispatch(repo: str, kind: str) -> bool:
    tok = os.environ.get("GITHUB_TOKEN", "")
    req = urllib.request.Request(f"https://api.github.com/repos/{repo}/dispatches", method="POST",
                                 data=json.dumps({"event_type": kind}).encode(),
                                 headers={"Authorization": f"Bearer {tok}", "Accept": "application/vnd.github+json",
                                          "User-Agent": "wtd-watch"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status == 204
    except Exception as e:
        print("dispatch failed:", kind, e, flush=True)
        return False


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--site", required=True)
    ap.add_argument("--repo", required=True)
    ap.add_argument("--minutes", type=float, default=100)
    ap.add_argument("--every", type=float, default=4, help="minutes between looks")
    ap.add_argument("--once", action="store_true")
    a = ap.parse_args()
    end, asked = time.time() + a.minutes * 60, None
    while True:
        now = datetime.now(timezone.utc)
        noaa = newest_complete(now)
        n, wait = lacking(site_json(a.site, "wafs/index.json"), noaa), due(now, noaa)
        age = lists_age(site_json(a.site, "sigmet/latest.json"), now)
        stamp, run = f"{now:%H:%MZ}", f"{noaa:%d %HZ}" if noaa else "none"
        if a.once:
            print(f"NOAA's newest complete run {run}, times the site could improve: {n}; its warnings are {age:.0f} min old")
            return 0 if n or age > LISTS_OLD else 1
        if (n or age > LISTS_OLD) and (asked is None or n and asked[0] != noaa or time.time() - asked[1] > 25 * 60):   # a refresh takes a few minutes to go live
            ok = dispatch(a.repo, "refresh")
            print(f"::notice title=Watch::{stamp} " + (f"NOAA {run} is out, {n} times to renew" if n else f"warnings and reports {age:.0f} min old")
                  + (" -> refresh asked" if ok else " -> refresh failed"), flush=True)
            if ok:
                asked = (noaa, time.time())
        if not n and wait > WAIT:
            print(f"::notice title=Watch::{stamp} has NOAA {run}; the next is due in {wait / 60:.1f} h", flush=True)
            return 0
        if not n:
            print(f"{stamp} the site has NOAA {run}; the next is due in {wait:.0f} min", flush=True)
        if time.time() + a.every * 60 > end:
            return 0
        time.sleep(a.every * 60)


if __name__ == "__main__":
    sys.exit(main())
