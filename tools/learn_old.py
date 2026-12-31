#!/usr/bin/env python3
"""The model of tools/learn_bumps.py on the back tester's old days: what it would have seen on every day from March 2023 to January 2024.

    python tools/learn_old.py day YYYYMMDD OUT      one day -> OUT/x<CODE>-<YYYYMMDD>.npz, as learn_bumps.py keeps its days (about 5 min)
    python tools/learn_old.py learn DIR             the model, from every open day in DIR -> tools/bumps_model.txt.gz (commit it)
    python tools/learn_old.py final DIR             that model on the LOCKED days, against NOAA's old forecast: once, for a finished choice

The official maps of those days are gone. NOAA's own old forecast, which is half of them (tools/back_test.py), stands in, made to look
like them: nothing below 0.14, steps of 0.02, the maps' heights. Read by .github/workflows/learnold.yml into the release "backtest-inputs".
The days LOCKED in back_test.py are read too: not to be learned from or scored before a model is chosen.

It learns from two judges at once: which stretches were the bumpiest 5% (flights, worldwide), and which pilots' reports said moderate or
worse (nearly all North American). Told apart, each teaches its own thing: from the flights alone, wind speed and mountain waves shake
the vertical rate without pilots minding. SHARE is the pilots' part of the say, chosen on the open days (30 Dec 2026).
"""
import glob
import gzip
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

CODE = 2
SHARE, PLACES = 0.95, 6000        # stretches of each day
TREES = 150
FREE = [n for n in g.BUMP_ALL if any(x in n for x in ("speed", "stability", "vorticity", "divergence", "theta", "mountain", "storm"))]     # may go either way; the rest only make it rougher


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


def teach(X, rank, said_X, said, trees=TREES, share=SHARE, least=1000):
    import lightgbm as lgb
    y = [(rank >= lb.BUMPY).astype(float), (said >= 2).astype(float)]
    say = [np.sum(v * (1 - v.mean())) for v in y]
    w = [1.0, say[0] / say[1] * share / (1 - share)]
    each = lambda f: np.concatenate([np.full(len(v), f(k)) for k, v in enumerate(y)])
    opt = dict(objective="binary", learning_rate=.1, num_leaves=6, monotone_constraints=[int(n not in FREE) for n in g.BUMP_ALL], min_data_in_leaf=least, feature_fraction=.5, bagging_fraction=.7,
               bagging_freq=1, lambda_l2=20, max_bin=127, verbose=-1, seed=1, boost_from_average=False)
    start = each(lambda k: np.log(y[k].mean() / (1 - y[k].mean())))         # the two judges call different shares bumpy
    return lgb.train(opt, lgb.Dataset(np.concatenate([X, said_X]).astype("float32"), np.concatenate(y), weight=each(lambda k: w[k]), init_score=start), trees)


def kept(folder, locked=False):
    """{day: its table} of the open days, or of the locked ones."""
    out = {}
    for k, d in enumerate(bt.days()):
        path = os.path.join(folder, f"x{CODE}-{d:%Y%m%d}.npz")
        if (k in bt.LOCKED) == locked and os.path.exists(path):
            with np.load(path) as z:
                t = dict(z)
            i = np.sort(np.random.default_rng(1).permutation(len(t["rms"]))[:PLACES])
            out[f"{d:%Y%m%d}"] = {n: v if n.startswith("said") else v[i] for n, v in t.items()}
    return out


def learn(folder):
    days = list(kept(folder).values())
    all_of = lambda k: np.concatenate([d[k] for d in days])
    m = teach(all_of("X"), lb.bumpiness(all_of("type"), all_of("rms")), all_of("said_X"), all_of("said"))
    with open(lb.MODEL, "wb") as f:
        f.write(gzip.compress(m.model_to_string().encode(), mtime=0))
    print(f"learned from {len(days)} days, {len(all_of('rms'))} stretches and {len(all_of('said'))} reports; {os.path.getsize(lb.MODEL) / 1e3:.0f} KB")


def final(folder):
    a, b, p = lb.compare(kept(folder, True), folds=4)
    for r in a:
        print(f"{r:14} NOAA    {lb.line(a[r])}\n{'':14} learned {lb.line(b[r])}")
    print(lb.word(p), "\nbetter" if lb.better(a, b, p) else "\nnot better")


if __name__ == "__main__":
    if sys.argv[1:2] == ["day"] and len(sys.argv) == 4:
        one_day(datetime.strptime(sys.argv[2], "%Y%m%d").replace(tzinfo=timezone.utc), sys.argv[3])
    elif sys.argv[1:2] == ["learn"]:
        learn(sys.argv[2])
    elif sys.argv[1:2] == ["final"]:
        final(sys.argv[2])
    else:
        raise SystemExit(__doc__)
