#!/usr/bin/env python3
"""Teaches the site what lies between NOAA's flight levels (--mirror in gtg_route.py uses it for BETWEEN).

    python tools/learn_between.py OUT_DIR          writes model.txt.gz and index.json, learned from recent runs
    python tools/learn_between.py --score [runs]   learns from the older half of the runs, scores on the newer half

In recent runs of NOAA's maps each inner level is held back and learned from the two either side, WTD's GFS estimate and what
goes into it (between_inputs). The seasons change slowly, so the published model (WTD_SITE) is taken over for a week.
"""
import gzip
import json
import os
import sys
import time
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import numpy as np  # noqa: E402

import gtg_route as g  # noqa: E402

CODE = 1                # raise it when what goes into the model changes, so the published one isn't taken over
KEEP_S = 7 * 86400
HOURS = (9, 18, 27, 36)
HELD = (270, 300, 340, 390)
ROWS = 60000            # places learned from per map and level
T0 = time.time()
say = lambda *a: print(f"[{time.time() - T0:4.0f} s]", *a, flush=True)


def official(run, hours=HOURS):
    with ThreadPoolExecutor(3) as ex:
        got = list(ex.map(lambda f: g.fetch_wafs_levels(run, f), hours))
    return None if any(x is None for x in got) else dict(zip(hours, got))


def cases(run, fhr, off, rows):
    """[(level, places, inputs, official EDR)] of one map; rows: how many places to take, None for all."""
    g.WIND_HPA = list(range(125, 451, 25))
    est, parts = g.fetch_between(run, fhr, {fl: p for fl, p in g.LEVEL_HPA.items() if fl in g.WAFS_LEVELS})
    est, out = g.fit_between(est, off), []
    rng = np.random.default_rng(fhr)
    for fl in HELD:
        X = g.between_inputs(off, est, parts, fl)
        n = np.flatnonzero(AREA > 0)[::2] if rows is None else rng.choice(X.shape[0], rows, replace=False, p=AREA / AREA.sum())
        out.append((fl, n, X[n], off[fl].ravel()[n]))
    return out


def area():
    """How much ground each pixel stands for; 0 beyond 72 degrees."""
    h, w = g.WAFS_SIZE[1], g.WAFS_SIZE[0]
    la = g.wafs_lats()
    return np.repeat(np.where(np.abs(la) < 72, np.cos(np.radians(la)) ** 2, 0)[:, None], w, 1).ravel()


AREA = area()


def gather(want, step, rows, skip=6):
    """{run: cases} of the newest runs, step hours apart."""
    now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    run, got = now - timedelta(hours=now.hour % 6 + skip), {}
    with ProcessPoolExecutor(3) as ex:
        for _ in range(want + 4):
            off = official(run)
            if off:
                got[run] = [ex.submit(cases, run, f, off[f], rows) for f in HOURS]
            if len(got) == want:
                break
            run -= timedelta(hours=step)
        out = {}
        for r, fs in got.items():
            try:
                out[r] = [c for f in fs for c in f.result()]
                say(f"run {r:%d %b %HZ} read")
            except Exception as e:
                say(f"run {r:%d %b %HZ}: {e}")
    return out


def teach(X, y, trees=300, leaves=95):
    """The model: the EDR to expect (blank counts as LEARN_BETWEEN_LOW), and how its answers map onto the maps' own spread of EDR."""
    import lightgbm as lgb
    opt = dict(objective="l2", learning_rate=.1, num_leaves=leaves, min_data_in_leaf=100, feature_fraction=.6, bagging_fraction=.8, bagging_freq=1, lambda_l2=5, max_bin=127, verbose=-1, seed=1)
    held = np.arange(len(y)) % 5 == 0                 # not learned from: its answers there are as spread as on a new map
    m = lgb.train(opt, lgb.Dataset(X[~held], np.where(y[~held] > 0, np.minimum(y[~held], .5), g.BETWEEN_LOW)), trees)
    p = m.predict(X[held])
    shown = np.sort(np.unique(y[y > 0]))
    cuts = [[round(float(v), 2), float(np.quantile(p, 1 - np.mean(y[held] >= v - .001)))] for v in shown if np.sum(y[held] >= v - .001) >= 30]
    return m, cuts


def score():
    runs = gather(int(sys.argv[2]) if len(sys.argv) > 2 else 8, 18, None)
    order = sorted(runs); old, new = order[:len(order) // 2], order[len(order) // 2:]
    rng, X, y = np.random.default_rng(2), [], []
    for r in old:
        for fl, n, x, t in runs[r]:
            k = rng.choice(len(t), ROWS, replace=False, p=AREA[n] / AREA[n].sum()); X.append(x[k]); y.append(t[k])
    X, y = np.concatenate(X), np.concatenate(y); say(len(y), "places")
    names, SC, W = g.BETWEEN_INPUTS, {}, AREA[np.flatnonzero(AREA > 0)[::2]]

    def add(name, f, t):
        s = SC.setdefault(name, np.zeros((3, 3)))
        for c, thr in enumerate((.1399, .1999, .2999)):
            a, b = f >= thr, t >= thr
            s[c] += W[a & b].sum(), W[a & ~b].sum(), W[b & ~a].sum()
    lev = np.concatenate([np.full(ROWS, c[0]) for r in old for c in runs[r]])
    drop = lambda *w: [i for i, n in enumerate(names) if not n.startswith(w)]
    every, plain = drop(), drop("share", "gap")
    ways = [("all", every, 300, 0), ("all, 600 trees", every, 600, 0), ("without the differences", drop("d "), 300, 0), ("without share and gap", plain, 300, 0)]
    ways += [(f"FL{fl} never seen", k, 300, fl) for fl in (300, 340) for k in (every,)] + [(f"FL{fl} never seen, without share and gap", plain, 300, fl) for fl in (300, 340)]
    for way, keep, trees, unseen in ways:
        ok = lev != unseen; m, cuts = teach(X[ok][:, keep], y[ok], trees); say(way, "learned")
        if way == "all":
            gain = m.feature_importance("gain"); print("  ".join(f"{names[i]} {100 * gain[i] / gain.sum():.1f}" for i in np.argsort(-gain)[:30]), flush=True)
        for r in new:
            for fl, n, x, t in runs[r]:
                if unseen and fl != unseen:
                    continue
                f = g.between_values(m.predict(x[:, keep]), cuts); add(way, f, t)
                if way == "all":
                    add(f"  FL{fl} learned", f, t); add(f"  FL{fl} rule", g.between_step(x[:, 0]), t); add("rule", g.between_step(x[:, 0]), t)
    print("light or worse | moderate or worse | EDR 0.30 or more")
    for n, s in SC.items():
        print(n.ljust(40), "  |  ".join(f"finds {100 * h / (h + m):5.1f} right {100 * h / (h + f):5.1f} overlap {100 * h / (h + f + m):5.1f} area {100 * (h + f) / (h + m):4.0f}%" for h, f, m in s), flush=True)


def main(out):
    os.makedirs(out, exist_ok=True)
    site, now = os.environ.get("WTD_SITE", "").rstrip("/"), time.time()
    try:
        ix = json.loads(g.http_get(f"{site}/data/model/index.json", timeout=30, tries=2)) if site else {}
        if ix.get("code") == CODE and now - ix["made"] < KEEP_S and g.site_file(site, "model", "model.txt.gz", out, lambda b: bool(gzip.decompress(b))):
            with open(os.path.join(out, "index.json"), "w") as f:
                json.dump(ix, f)
            return say(f"the published model, learned {(now - ix['made']) / 86400:.1f} days ago")
    except Exception as e:
        say(f"no published model: {e}")
    runs = gather(9, 18, ROWS)
    if len(runs) < 4:
        raise SystemExit("not enough runs to learn from")
    m, cuts = teach(np.concatenate([c[2] for r in runs.values() for c in r]), np.concatenate([c[3] for r in runs.values() for c in r]))
    text = gzip.compress(m.model_to_string().encode(), mtime=0)
    with open(os.path.join(out, "model.txt.gz"), "wb") as f:
        f.write(text)
    with open(os.path.join(out, "index.json"), "w") as f:
        json.dump({"code": CODE, "made": int(now), "inputs": list(g.BETWEEN_INPUTS), "cuts": cuts, "runs": [f"{r:%Y-%m-%dT%HZ}" for r in sorted(runs)]}, f)
    say(f"learned from {len(runs)} runs, {len(text) // 1000} KB")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    score() if sys.argv[1] == "--score" else main(sys.argv[1])
