#!/usr/bin/env python3
"""Score the WTD estimate and NOAA's real GTG against today's pilot reports.

Pilot reports (PIREPs) say what turbulence an aircraft actually met. Nearly all of
them come from the US, which is also where NOAA's real GTG is public, so the two
forecasts can be compared at the same reports:

  1. downloads the turbulence PIREPs of the last few hours at FL200-FL440 over the US
     from the aviationweather.gov data API,
  2. works out the WTD estimate from GFS for those times,
  3. downloads real GTG (1-hour forecasts) for the same times, and
  4. reads both at each report and prints how well each separates rough from smooth.

Run:  python tools/score_pireps.py [hours, default 6]     (about 3 minutes)
"""
import json
import math
import os
import sys
import tempfile
from datetime import datetime, timedelta, timezone

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fit_to_gtg as f  # noqa: E402
g = f.g

API = "https://aviationweather.gov/api/data/pirep?format=json&bbox=24,-125,50,-67&age={age}"
RANK = {"NEG": 0, "SMTH-LGT": 1, "LGT": 1, "LGT-MOD": 2, "MOD": 3, "MOD-SEV": 4, "SEV": 4, "EXTM": 4}
NAMES = ["smooth", "light", "light to moderate", "moderate", "severe"]
FLS = range(200, 441, 10)


def reports(age):
    raw = json.loads(g.http_get(API.format(age=age), timeout=60))
    out = []
    for p in raw:
        try:
            fl, how = int(p["fltLvl"]), RANK[p["tbInt1"]]
        except (KeyError, TypeError, ValueError):
            continue
        if 200 <= fl <= 440:
            out.append({"lat": p["lat"], "lon": p["lon"] % 360, "fl": fl, "rank": how,
                        "when": datetime.fromtimestamp(p["obsTime"], timezone.utc)})
    return out


def wtd_fields(times):
    """{valid time: {hpa: Crop of EDR}} from the newest GFS run that has each time."""
    out = {}
    for valid in times:
        for back in (0, 6, 12):
            cyc = valid - timedelta(hours=valid.hour % 6 or 6) - timedelta(hours=back)
            fhr = int((valid - cyc).total_seconds() // 3600)
            hh, pairs = cyc.strftime("%H"), []
            base = g.GFS_MIRRORS[0].format(ymd=cyc.strftime("%Y%m%d"), hh=hh)
            try:
                with tempfile.TemporaryDirectory() as tmp:
                    for tmpl in g.GFS_FILES:
                        pairs += g.fetch_gfs_file(base + tmpl.format(hh=hh, fhr=fhr), f.WIN, tmp)
            except Exception:
                continue
            out[valid] = g.gfs_hour_fields(pairs)[0]
            g.log(f"  WTD {valid:%d %HZ} from GFS {cyc:%d %HZ} f{fhr:03d}")
            break
    return out


def wtd_at(fields, r):
    times = sorted(fields)
    a = max([t for t in times if t <= r["when"]], default=times[0])
    b = min([t for t in times if t >= r["when"]], default=times[-1])
    w = 0.0 if a == b else (r["when"] - a) / (b - a)
    vals = []
    for t in (a, b):
        levs = sorted(fields[t], key=lambda p: abs(g.hpa_to_fl(p) - r["fl"]))[:2]
        fa, fb = g.hpa_to_fl(levs[0]), g.hpa_to_fl(levs[1])
        k = min(1.0, max(0.0, (r["fl"] - fa) / (fb - fa))) if (fa - r["fl"]) * (fb - r["fl"]) < 0 else 0.0
        vals.append((1 - k) * g.corridor_max(fields[t][levs[0]], r["lat"], r["lon"], 0)
                    + k * g.corridor_max(fields[t][levs[1]], r["lat"], r["lon"], 0))
    return (1 - w) * vals[0] + w * vals[1]


def gtg_fields(hours):
    """{valid hour: {FL: 2-D EDR}} from GTG 1-hour forecasts, on the 0.25-degree grid."""
    out = {}
    metres = {int(fl * 30.48): fl for fl in FLS}
    for valid in hours:
        try:
            d = f.gtg_case(valid - timedelta(hours=1), 1, metres, ("EDPARM",))
        except Exception as e:
            g.log(f"  GTG {valid:%d %HZ} not available: {str(e)[:60]}")
            continue
        out[valid] = {fl: a for (_, fl), a in d.items()}
        g.log(f"  GTG {valid:%d %HZ}")
    return out


def gtg_at(fields, r):
    hour = min(fields, key=lambda t: abs(t - r["when"]))
    fl = min(fields[hour], key=lambda x: abs(x - r["fl"]))
    j, i = int(round((r["lat"] - f.LATS[0]) / 0.25)), int(round((r["lon"] - f.LONS[0]) / 0.25))
    if not (0 <= j < len(f.LATS) and 0 <= i < len(f.LONS)):
        return float("nan")
    return float(fields[hour][fl][j, i])


def auc(score, truth):
    return f.auc(np.asarray(score), np.asarray(truth, bool))


def main():
    age = int(sys.argv[1]) if len(sys.argv) > 1 else 6
    R = reports(age)
    if len(R) < 30:
        raise SystemExit(f"Only {len(R)} turbulence reports in the last {age} hours.")
    t0, t1 = min(r["when"] for r in R), max(r["when"] for r in R)
    floor3 = lambda t: t.replace(minute=0, second=0, microsecond=0) - timedelta(hours=t.hour % 3)
    times3 = [floor3(t0) + timedelta(hours=3 * k) for k in range(int((floor3(t1) + timedelta(hours=3) - floor3(t0)).total_seconds() // 10800) + 1)]
    hours = sorted({(r["when"] + timedelta(minutes=30)).replace(minute=0, second=0, microsecond=0) for r in R})
    g.log(f"{len(R)} reports, {t0:%d %H:%MZ} to {t1:%d %H:%MZ}")
    W, G = wtd_fields(times3), gtg_fields(hours)
    rows = [(r["rank"], wtd_at(W, r), gtg_at(G, r)) for r in R]
    rows = [x for x in rows if not (math.isnan(x[1]) or math.isnan(x[2]))]
    rank, wtd, gtg = (np.array(c) for c in zip(*rows))
    print(f"\n{len(rows)} pilot reports over the US, FL200-FL440, {t0:%d %b %H:%MZ} to {t1:%H:%MZ}")
    print(f"{'pilot reported':20s} {'reports':>7s} {'WTD mean EDR':>13s} {'GTG mean EDR':>13s}")
    for k, name in enumerate(NAMES):
        m = rank == k
        if m.any():
            print(f"{name:20s} {m.sum():7d} {wtd[m].mean():13.3f} {gtg[m].mean():13.3f}")
    mog, smooth = rank >= 3, rank <= 1
    print("\nTelling reports apart (0.5 is chance, 1 is perfect):      WTD    GTG")
    print(f"  moderate or worse from all other reports              {auc(wtd, mog):.2f}   {auc(gtg, mog):.2f}")
    print(f"  moderate or worse from smooth or light                {auc(wtd[mog | smooth], mog[mog | smooth]):.2f}   {auc(gtg[mog | smooth], mog[mog | smooth]):.2f}")
    print(f"  any turbulence from smooth                            {auc(wtd, rank >= 1):.2f}   {auc(gtg, rank >= 1):.2f}")
    for thr in (0.10, 0.15, 0.20):
        print(f"  share of moderate-or-worse reports with forecast EDR >= {thr:.2f}:  WTD {np.mean(wtd[mog] >= thr):4.0%}  GTG {np.mean(gtg[mog] >= thr):4.0%}"
              f"   (of smooth reports: WTD {np.mean(wtd[rank == 0] >= thr):4.0%}  GTG {np.mean(gtg[rank == 0] >= thr):4.0%})")
    print(f"  rank correlation between WTD and GTG at the reports:  {np.corrcoef(f.rank(wtd), f.rank(gtg))[0, 1]:.2f}")


if __name__ == "__main__":
    main()
