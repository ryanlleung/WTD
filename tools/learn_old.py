#!/usr/bin/env python3
"""The model of tools/learn_bumps.py on the back tester's old days: what it would have seen on every day from March 2023 to January 2024.

    python tools/learn_old.py day YYYYMMDD OUT      one day -> OUT/x<CODE>-<YYYYMMDD>.npz, as learn_bumps.py keeps its days (about 5 min)

The official maps of those days are gone. NOAA's own old forecast, which is half of them (tools/back_test.py), stands in, made to look
like them: nothing below 0.14, steps of 0.02, the maps' heights. Read by .github/workflows/learnold.yml into the release "backtest-inputs".
The days LOCKED in back_test.py are read too: not to be learned from or scored before a model is chosen.
"""
import os
import sys
import time
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(HERE, "..")]
import numpy as np  # noqa: E402

import back_test as bt  # noqa: E402
import gtg_route as g  # noqa: E402
import learn_bumps as lb  # noqa: E402

CODE = 1


def drawn(v):
    """EDR as the map images give it: 0 where they show nothing, else the middle of a step of 0.02."""
    return np.where(v >= g.WAFS_MIN - 1e-6, np.floor((v - g.WAFS_MIN) / .02 + 1e-4) * .02 + g.WAFS_MIN + .01, 0).astype("float32")


def old_maps(run, fhr):
    """In the place of fetch_wafs_levels: the maps' heights from FL240 up."""
    got = bt.noaa(run, fhr)
    return {fl: drawn(got[fl]) for fl in g.WAFS_LEVELS if fl in got}


def one_day(day, out, rows=None, reports=None):
    t0, own = time.time(), g.fetch_wafs_levels
    rows = lb.flown(day) if rows is None else rows
    if len(rows) < 20000:
        raise RuntimeError(f"only {len(rows)} stretches: the archive wasn't read whole")
    said = bt.pilots(day) if reports is None else reports
    g.fetch_wafs_levels = old_maps
    try:
        z = lb.day_table(day, rows=rows, reports=[(la, lo, fl, t, s) for t, la, lo, fl, s in said])
    finally:
        g.fetch_wafs_levels = own
    os.makedirs(out, exist_ok=True)
    path = os.path.join(out, f"x{CODE}-{day:%Y%m%d}.npz")
    np.savez_compressed(path, **z)
    print(f"::notice title=Inputs {day:%Y-%m-%d}::{len(rows)} stretches, {len(z['rms'])} kept, {len(z['said'])} reports; moderate shown in {(z['off'] >= .199).mean():.1%}; "
          f"{time.time() - t0:.0f} s, {os.path.getsize(path) / 1e6:.1f} MB", flush=True)
    return path


if __name__ == "__main__":
    if sys.argv[1:2] == ["day"] and len(sys.argv) == 4:
        one_day(datetime.strptime(sys.argv[2], "%Y%m%d").replace(tzinfo=timezone.utc), sys.argv[3])
    else:
        raise SystemExit(__doc__)
