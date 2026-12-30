#!/usr/bin/env python3
"""Keeps NOAA's official turbulence maps, which NOAA deletes after four weeks, so that WTD can later be tested on them.

    python tools/save_maps.py WORK        (every past day not kept yet, oldest first, for up to MINUTES)

A zip a day (about 19 MB): all four runs, +6 to +48 h, the eight heights and the storm cover, NOAA's own pictures unchanged, as
<YYYYMMDD>_<run>_F<hours>_wafs_<product>_m.png. They go to this repository's releases, one release a month ("maps-2026-12"), which
take up no room in the code. Run once a day by .github/workflows/routes.yml with gh signed in; days missed are caught up on while
NOAA still has them. tools/accuracy.py and tools/back_test.py read the same pictures (decode_wafs_png in gtg_route.py).
"""
import http.client
import io
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import gtg_route as g  # noqa: E402

DAYS, MINUTES = 29, 40
WAIT_DAYS = 3           # a day with pictures missing is tried again until it is this old, then kept as it is
LEAST = 100             # fewer pictures than this of the 540 aren't a day worth keeping
PRODUCTS = [*g.WAFS_LEVELS.values(), g.WAFS_CB]
PNG = b"\x89PNG\r\n\x1a\n"


def pictures(day):
    """[(file name, address)] of one UTC day's runs."""
    urls = [g.wafs_url(day + timedelta(hours=h), f, p) for h in (0, 6, 12, 18) for f in g.WAFS_HOURS for p in PRODUCTS]
    return [(u.rsplit("/", 1)[1], u) for u in urls]


def get(url, tries=4):
    """A picture; None if NOAA doesn't have it. Raises when there is no answer."""
    for k in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "wtd-turbulence"}), timeout=40) as r:
                body = r.read()
            if body.startswith(PNG) and body.rstrip(b"\0\r\n").endswith(b"IEND\xaeB`\x82"):
                return body
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
        except (OSError, http.client.HTTPException):
            pass
        time.sleep(2 * 2 ** k)
    raise OSError(f"no whole picture from {url}")


def pack(day, fetch=get):
    """(zip as bytes, pictures in it, pictures missing)."""
    want = pictures(day)
    with ThreadPoolExecutor(6) as ex:
        got = list(ex.map(lambda x: fetch(x[1]), want))
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_STORED) as z:           # pictures are packed already
        for (name, _), body in zip(want, got):
            if body:
                z.writestr(zipfile.ZipInfo(name, (day.year, day.month, day.day, 0, 0, 0)), body)
    n = sum(b is not None for b in got)
    return out.getvalue(), n, len(want) - n


def gh(*args):
    return subprocess.run(["gh", *args], check=True, capture_output=True, text=True).stdout


class Releases:
    """Where the zips are kept: a release a month."""
    def __init__(self):
        self.repo, self.has = os.environ.get("GITHUB_REPOSITORY", "ryanlleung/WTD"), {}

    def names(self, tag):
        """The files of one month's release; None if there is no such release."""
        if tag not in self.has:
            r = subprocess.run(["gh", "api", f"repos/{self.repo}/releases/tags/{tag}"], capture_output=True, text=True)
            if r.returncode and "404" not in r.stderr + r.stdout:
                raise RuntimeError(f"release {tag}: {r.stderr.strip()[:200]}")
            self.has[tag] = None if r.returncode else {a["name"] for a in json.loads(r.stdout)["assets"] if a["state"] == "uploaded"}
        return self.has[tag]

    def put(self, tag, path):
        if self.names(tag) is None:
            gh("release", "create", tag, "-R", self.repo, "--prerelease", "--latest=false", "--title", f"NOAA turbulence maps, {tag[5:]}",
               "--notes", "NOAA's public turbulence maps, kept because NOAA deletes them after four weeks (tools/save_maps.py). Source: NOAA / National Weather "
                          "Service, made with the UK Met Office. For testing past forecasts only, not for flying.")
            self.has[tag] = set()
        gh("release", "upload", tag, path, "-R", self.repo, "--clobber")
        self.has[tag].add(os.path.basename(path))


def run(work, now=None, store=None, fetch=get):
    """Keep the days not kept yet. How many were."""
    now, t0, store, n = now or datetime.now(timezone.utc), time.time(), store or Releases(), 0
    today = now.replace(hour=0, minute=0, second=0, microsecond=0)
    os.makedirs(work, exist_ok=True)
    for k in range(DAYS, 0, -1):                                       # the oldest first: it is the next to go
        day = today - timedelta(days=k)
        tag, name = f"maps-{day:%Y-%m}", f"{day:%Y%m%d}.zip"
        if name in (store.names(tag) or ()) or now - day < timedelta(hours=30):        # the 18Z run's last picture is out about 23Z
            continue
        if time.time() - t0 > MINUTES * 60:
            print(f"  {name}: left for the next run")
            break
        try:
            body, has, gone = pack(day, fetch)
        except OSError as e:
            print(f"::warning title=Maps not saved::{day:%d %b}: {e}", flush=True)
            continue
        if has < LEAST or gone and k < WAIT_DAYS:
            print(f"  {name}: only {has} pictures" + (", tried again tomorrow" if k < WAIT_DAYS else ""))
            continue
        path = os.path.join(work, name)
        with open(path, "wb") as f:
            f.write(body)
        store.put(tag, path)
        os.remove(path)
        n += 1
        print(f"::notice title=Maps saved {day:%Y-%m-%d}::{has} pictures, {gone} missing, {len(body) / 1e6:.0f} MB", flush=True)
    return n


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    run(sys.argv[1])
