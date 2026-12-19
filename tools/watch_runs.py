"""Keeps the site's forecast fresh without anyone pressing anything.

GitHub runs this repository's scheduled workflows late or not at all (about 3 of 16 a day), and NOAA's
images for a run come out over several hours after it, so a fixed schedule copies the run before. This
runs inside one long GitHub job: every few minutes it compares the newest NOAA run whose last image (the
storm cover at F48) is out with the runs the published site uses, and when NOAA is ahead it starts the
forecast workflow (repository_dispatch "refresh"). Before the job's time is up it starts the next watcher
(repository_dispatch "watch"), so the chain keeps going; an hourly schedule restarts it if it breaks.

    python tools/watch_runs.py --site https://<owner>.github.io/<repo>/ --repo owner/repo [--minutes 340]
Needs GITHUB_TOKEN in the environment to send the dispatches. --once checks one time and exits (0 = the
site is behind).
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


def exists(url: str) -> bool:
    try:
        req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": "wtd-watch"})
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status == 200
    except Exception:
        return False


def newest_complete(now: datetime) -> datetime | None:
    """The newest NOAA run (of the last day) whose final storm image is out."""
    c = now.replace(minute=0, second=0, microsecond=0)
    c -= timedelta(hours=c.hour % 6)
    last = list(g.WAFS_HOURS)[-1]
    for k in range(4):
        run = c - timedelta(hours=6 * k)
        if exists(g.wafs_url(run, last, g.WAFS_CB)):
            return run
    return None


def site_run(site: str) -> datetime | None:
    """The newest run the published copy uses."""
    try:
        with urllib.request.urlopen(site.rstrip("/") + f"/data/wafs/index.json?t={int(time.time())}", timeout=30) as r:
            ix = json.load(r)
        runs = [t["run"] for t in ix.get("times", []) if t.get("run")]
        return max(datetime.fromisoformat(x.replace("Z", "+00:00")) for x in runs) if runs else None
    except Exception:
        return None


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


def behind(site: str) -> tuple[bool, datetime | None, datetime | None]:
    noaa, ours = newest_complete(datetime.now(timezone.utc)), site_run(site)
    return (noaa is not None and (ours is None or noaa > ours)), noaa, ours


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--site", required=True)
    ap.add_argument("--repo", required=True)
    ap.add_argument("--minutes", type=float, default=340)
    ap.add_argument("--every", type=float, default=8, help="minutes between checks")
    ap.add_argument("--once", action="store_true")
    a = ap.parse_args()
    if a.once:
        b, noaa, ours = behind(a.site)
        print(f"NOAA {noaa}, site {ours}, behind: {b}")
        return 0 if b else 1
    end, asked, first = time.time() + a.minutes * 60, None, True
    while time.time() < end:
        b, noaa, ours = behind(a.site)
        if first: print(f"::notice title=Watch start::NOAA newest complete {noaa}, site {ours}", flush=True); first = False
        stamp = datetime.now(timezone.utc).strftime("%H:%MZ")
        if b and (asked is None or time.time() - asked[1] > 40 * 60 or asked[0] != noaa):   # a refresh takes a few minutes to go live
            ok = dispatch(a.repo, "refresh")
            print("::notice title=Watch::" + (f"{stamp} NOAA {noaa:%d %HZ} is out, site has {ours:%d %HZ}" if ours else f"{stamp} NOAA {noaa:%d %HZ} is out, site has none"),
                  "-> refresh asked" if ok else "-> refresh failed", flush=True)   # a notice, readable from the run's annotations
            if ok:
                asked = (noaa, time.time())
        else:
            print(f"{stamp} up to date ({ours:%d %HZ})" if ours and not b else f"{stamp} waiting (NOAA {noaa}, site {ours})", flush=True)
        time.sleep(a.every * 60)
    dispatch(a.repo, "watch")   # the next watcher
    return 0


if __name__ == "__main__":
    sys.exit(main())
