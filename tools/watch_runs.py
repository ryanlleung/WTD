"""Starts the forecast workflow as soon as NOAA's next run is complete.

NOAA's images for a run come out over several hours, the last (the storm cover at F48) about 4 h 45 min after the run's
own time (04:47, 10:47, 16:48 and 22:49 UTC on 21 Dec 2026). The schedule in .github/workflows/watch.yml starts this many
times around those moments, because GitHub drops many scheduled starts, and once an hour otherwise. Each time it looks
once: if the site already has the newest run, whole, and the next isn't due within WAIT minutes, it ends in seconds. Otherwise
it stays, looks again every few minutes and asks for a refresh (repository_dispatch "refresh") when NOAA is ahead, until
the site has caught up.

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
WAIT = 45                                   # minutes before that moment it is worth waiting for


def newest_complete(now: datetime, exists=g.http_exists) -> datetime | None:
    """The newest NOAA run (of the last day) whose final storm image is out."""
    c = now.replace(minute=0, second=0, microsecond=0)
    c -= timedelta(hours=c.hour % 6)
    for k in range(4):
        run = c - timedelta(hours=6 * k)
        if exists(g.wafs_url(run, list(g.WAFS_HOURS)[-1], g.WAFS_CB)):
            return run
    return None


def site_index(site: str) -> dict | None:
    try:
        with urllib.request.urlopen(site.rstrip("/") + f"/data/wafs/index.json?t={int(time.time())}", timeout=30) as r:
            return json.load(r)
    except Exception:
        return None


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
        n, wait = lacking(site_index(a.site), noaa), due(now, noaa)
        stamp, run = f"{now:%H:%MZ}", f"{noaa:%d %HZ}" if noaa else "none"
        if a.once:
            print(f"NOAA's newest complete run {run}, times the site could improve: {n}")
            return 0 if n else 1
        if n:
            if asked is None or asked[0] != noaa or time.time() - asked[1] > 25 * 60:   # a refresh takes a few minutes to go live
                ok = dispatch(a.repo, "refresh")
                print(f"::notice title=Watch::{stamp} NOAA {run} is out, {n} times to renew " + ("-> refresh asked" if ok else "-> refresh failed"), flush=True)
                if ok:
                    asked = (noaa, time.time())
        elif wait > WAIT:
            print(f"::notice title=Watch::{stamp} up to date with NOAA {run}; the next is due in {wait / 60:.1f} h", flush=True)
            return 0
        else:
            print(f"{stamp} the site has NOAA {run}; the next is due in {wait:.0f} min", flush=True)
        if time.time() + a.every * 60 > end:
            return 0
        time.sleep(a.every * 60)


if __name__ == "__main__":
    sys.exit(main())
