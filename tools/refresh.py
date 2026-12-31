#!/usr/bin/env python3
"""Everything the site shows, gathered side by side. Run by .github/workflows/forecast.yml.

    python tools/refresh.py OUT_DIR

OUT_DIR already holds the page (site/). Each source below runs as its own process, all at once, so a refresh takes as
long as the slowest and not all of them in a row. WTD_SITE is the published site's address: a source that fails leaves
what the site has now, with the time it was fetched, instead of nothing. Only the forecast maps and the tests must
work: without them nothing is published and the site stays as it is.
"""
import json
import os
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "..")
sys.path.insert(0, ROOT)
import gtg_route as g  # noqa: E402

LETTERS = [f"r/{c}.json" for c in "ABCDEFGHIJKLMNOPQRSTUVWXYZ"]
# name, command, folder it fills, minutes allowed, files to keep from the site if it fails (None: it must work)
JOBS = [
    ("tests", ["tests/test_gtg_route.py"], None, 5, None),
    ("forecast maps", ["gtg_route.py", "--mirror", "{}"], "data/wafs", 20, None),
    ("levels between", ["tools/learn_between.py", "{}"], "data/model", 15, ["index.json", "model.txt.gz"]),   # for the next refresh's forecast maps
    ("hours between", ["tools/learn_middle.py", "{}"], "data/middle", 20, ["index.json", "model.txt.gz"]),   # the same
    ("learned from flights", ["tools/learn_bumps.py", "publish", "{}"], "data/bumps", 3, ["index.json", "model.txt.gz"]),   # the same
    ("winds", ["gtg_route.py", "--mirror-winds", "{}"], "data/wind", 10, ["index.json"]),
    ("warnings", ["tools/sigmets.py", "{}"], "data/sigmet", 4, ["latest.json"]),
    ("reports", ["tools/pireps.py", "{}"], "data/pirep", 5, ["latest.json"]),
    ("storm tops", ["tools/satellite.py", "{}"], "data/sat", 6, ["index.json", "now.png"]),
    ("airport weather", ["tools/airport_wx.py", "{}"], "data/wx", 5, ["airports.json"] + LETTERS),
    ("outlines", ["tools/geo.py", "{}", ".geo"], "geo", 10, []),
    ("terrain", ["tools/terrain.py", "{}", ".terrain"], "geo/terrain", 15, []),
    ("airport terrain", ["tools/airport_terrain.py", "{}", ".apterrain"], "geo/airports", 25, []),
    ("flight numbers", ["tools/flight_numbers.py", "{}", ".ways/ways.json.gz"], "data/flights", 3, ["index.json"] + [f"{c}.json" for c in "ABCDEFGHIJKLMNOPQRSTUVWXYZ"] + [f"no{c}.json" for c in "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"]),
    ("weather in town", ["tools/city_wx.py", "{}"], "data/city", 5, ["index.json"] + [f"{c}.json" for c in "ABCDEFGHIJKLMNOPQRSTUVWXYZ"]),
    ("routes flown", ["tools/all_routes.py", "publish", "{}", ".ways"], "data/ways", 3, []),   # read once a day by routes.yml
    ("accuracy", ["tools/accuracy.py", "publish", "{}"], "data/accuracy", 2, ["index.json"]),   # scored once a day by routes.yml
    ("past routes", ["tools/vault.py", "export", "{}"], "data/tracks", 2, None),
]


def keep(site, folder, names, out):
    """Take over the published files of a source that failed; how many came."""
    got = 0
    for name in names:
        try:
            body = g.http_get(f"{site}/{folder}/{name}", timeout=30, tries=2)
        except Exception:
            continue
        path = os.path.join(out, folder, name)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(body)
        got += 1
        if folder == "data/wind" and name == "index.json":
            got += keep(site, folder, [t["file"] for t in json.loads(body)["times"]], out)
    return got


def run(job, out, site):
    """(name, seconds, output, what went wrong or "")."""
    name, cmd, folder, minutes, spare = job
    t0, dst = time.time(), os.path.join(out, folder) if folder else ""
    cmd = [sys.executable] + [c.replace("{}", dst) for c in cmd]
    try:
        p = subprocess.run(cmd, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=minutes * 60)
        text, bad = p.stdout.decode("utf-8", "replace"), f"exit {p.returncode}" if p.returncode else ""
    except subprocess.TimeoutExpired as e:
        text, bad = (e.stdout or b"").decode("utf-8", "replace"), f"no end after {minutes} min"
    if bad and spare:
        n = keep(site, folder, spare, out) if site else 0
        bad += f", kept {n} published files" if n else ", nothing published to keep"
    return name, time.time() - t0, text, bad


def main(argv):
    if len(argv) != 2:
        raise SystemExit(__doc__)
    out, site = os.path.abspath(argv[1]), os.environ.get("WTD_SITE", "").rstrip("/")
    must = {j[0] for j in JOBS if j[4] is None}
    with ThreadPoolExecutor(len(JOBS)) as ex:
        done = list(ex.map(lambda j: run(j, out, site), JOBS))
    for name, secs, text, bad in done:     # one after the other, so the log reads in order
        print(f"::group::{name} ({secs:.0f} s){': ' + bad if bad else ''}\n{text.rstrip()}\n::endgroup::", flush=True)
    print("::notice title=Time taken::" + ", ".join(f"{n} {s:.0f} s" for n, s, _, _ in done), flush=True)
    for name, _, text, bad in done:
        if bad:
            print(f"::{'error' if name in must else 'warning'} title={name}::{bad}", flush=True)
    return 1 if any(bad and name in must for name, _, _, bad in done) else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
