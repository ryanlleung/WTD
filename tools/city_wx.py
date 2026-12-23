#!/usr/bin/env python3
"""The weather in town by the hour at every airport, for the page's Weather sheet: temperature, sky and gusts.

    python tools/city_wx.py OUT_DIR

From one run of NOAA's GFS (0.25 degree, open data on AWS), read at the grid point nearest each airport of
site/airports.json. An airport's own forecast (TAF) has no temperature by the hour and covers a few thousand airports.
Writes one file per first letter of the airport code, <letter>.json: {"t0": first hour (s), "a": {"NRT": [temperatures in
C, a digit an hour for the sky (SKY), gusts in km/h]}}, and index.json. The published files (WTD_SITE) are taken over
until a newer run is out. Needs eccodes and numpy.
"""
import json
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, ".."))
import gtg_route as g  # noqa: E402

CODE = 1                # raise it when the files' contents change, so the published ones aren't taken over
HOURS = 72              # from now: the maps' two days, a long flight, and the hours after it lands
FILE = "gfs.t{hh}z.pgrb2.0p25.f{fhr:03d}"
WANT = {("TMP", "2 m above ground"): "t", ("GUST", "surface"): "g", ("TCDC", "entire atmosphere"): "c", ("PRATE", "surface"): "r",
        ("CAPE", "surface"): "e", ("CSNOW", "surface"): "s", ("CFRZR", "surface"): "z"}
SKY = ["clear", "part", "cloud", "drizzle", "rain", "heavy", "snow", "heavysnow", "ice", "storm"]   # the digits, as app.js reads them


def sky(c, r, e, s, z):
    """Digits (SKY) from cloud cover (%), rain (mm/h), CAPE (J/kg) and whether what falls is snow or freezes."""
    import numpy as np
    k = np.where(c < 25, 0, np.where(c < 70, 1, 2))
    k = np.where(r >= 0.1, 3, k)
    k = np.where(r >= 0.5, 4, k)
    k = np.where(r >= 4, 5, k)
    k = np.where((r >= 1) & (e >= 1000), 9, k)
    k = np.where((r >= 0.1) & (s > 0), np.where(r >= 2, 7, 6), k)
    return np.where((r >= 0.1) & (z > 0), 8, k)


def pick(recs):
    """{letter: record} of the fields wanted, at the hour itself and not the average up to it."""
    out = {}
    for r in recs:
        k = WANT.get((r.var, r.level.split(" (")[0]))
        if k and " ave " not in r.desc and k not in out:
            out[k] = r
    return out


def read_hour(url, iy, ix):
    """(temperature C, sky digit, gust km/h) at each airport."""
    import eccodes as ec
    import numpy as np
    recs = pick(g.parse_idx(g.http_get(url + ".idx", timeout=30).decode()))
    if len(recs) < len(WANT):
        raise RuntimeError(f"{url}: only {sorted(recs)}")
    v = {}
    for k, r in recs.items():
        h = ec.codes_new_from_message(g.http_get(url, (r.start, r.end)))
        try:
            nx, ny = ec.codes_get(h, "Ni"), ec.codes_get(h, "Nj")
            if (nx, ny) != (1440, 721):
                raise RuntimeError(f"{url}: a grid of {nx} x {ny}")
            v[k] = ec.codes_get_values(h).reshape(ny, nx)[iy, ix]
        finally:
            ec.codes_release(h)
    return np.rint(v["t"] - 273.15).astype(int), sky(v["c"], v["r"] * 3600, v["e"], v["s"], v["z"]), np.rint(v["g"] * 3.6).astype(int)


def newest(now, first=1):
    """(run, base address) of the newest run that reaches HOURS from now."""
    c = now.replace(minute=0, second=0, microsecond=0)
    c -= timedelta(hours=c.hour % 6)
    for k in range(6):
        run = c - timedelta(hours=6 * k)
        hh, fhr = run.strftime("%H"), int((now - run).total_seconds() // 3600) + HOURS
        base = g.GFS_MIRRORS[0].format(ymd=run.strftime("%Y%m%d"), hh=hh)
        if fhr <= 120 and g.http_exists(base + FILE.format(hh=hh, fhr=fhr) + ".idx"):
            return run, base
    raise SystemExit("no GFS run is out")


def published(site, run):
    """The site's own files if they are from this run and this code, else None."""
    try:
        index = json.loads(g.http_get(f"{site}/data/city/index.json", timeout=30, tries=2))
        if index.get("code") != CODE or index["run"] != run:
            return None
        with ThreadPoolExecutor(8) as ex:
            return index, dict(zip(index["letters"], ex.map(lambda c: json.loads(g.http_get(f"{site}/data/city/{c}.json", timeout=30, tries=2)), index["letters"])))
    except Exception:
        return None


def by_letter(codes, t0, hours):
    """{letter: file} from the hours in order, each (temperatures, digits, gusts) by airport."""
    out = {}
    for i, c in enumerate(codes):
        out.setdefault(c[0], {"t0": t0, "a": {}})["a"][c] = [[int(h[0][i]) for h in hours], "".join(str(int(h[1][i])) for h in hours), [int(h[2][i]) for h in hours]]
    return out


def main(argv):
    if len(argv) != 2:
        raise SystemExit(__doc__)
    now = datetime.now(timezone.utc)
    run, base = newest(now)
    site, name = os.environ.get("WTD_SITE", "").rstrip("/"), run.strftime("%Y-%m-%dT%HZ")
    old = published(site, name) if site else None
    if old:
        index, files = old
    else:
        import numpy as np
        with open(os.path.join(HERE, "..", "site", "airports.json"), encoding="utf-8") as f:
            ap = [a for a in json.load(f)["airports"] if a[0]]
        iy = np.rint((90 - np.array([a[3] for a in ap], float)) * 4).astype(int)
        ix = np.rint((np.array([a[4] for a in ap], float) % 360) * 4).astype(int) % 1440
        f0 = max(0, int((now - run).total_seconds() // 3600) - 1)
        urls = [base + FILE.format(hh=run.strftime("%H"), fhr=f) for f in range(f0, f0 + HOURS + 2)]
        with ThreadPoolExecutor(8) as ex:
            hours = list(ex.map(lambda u: read_hour(u, iy, ix), urls))
        files = by_letter([a[0] for a in ap], int(run.timestamp()) + f0 * 3600, hours)
        index = {"fetched": int(time.time()), "code": CODE, "run": name, "source": "NOAA GFS 0.25 degree", "letters": sorted(files)}
    os.makedirs(argv[1], exist_ok=True)
    size = 0
    for n, doc in [*files.items(), ("index", index)]:
        path = os.path.join(argv[1], n + ".json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(doc, f, separators=(",", ":"))
        size += os.path.getsize(path)
    print(f"::notice title=Weather in town::run {name}, {sum(len(f['a']) for f in files.values())} airports, {size / 1e6:.1f} MB, "
          f"{'kept from the site' if old else 'read again'}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
