#!/usr/bin/env python3
"""Teaches the site what NOAA's maps look like between two forecast times (--mirror in gtg_route.py uses it for the maps half way).

    python tools/learn_middle.py OUT_DIR          writes model.txt.gz and index.json, learned from recent runs
    python tools/learn_middle.py --due DATA_DIR   exit 0 if a refresh with WTD_EXTRA=1 would have something to do (forecast.yml)
    python tools/learn_middle.py --score [runs]   learns from the older half of the runs, scores on the newer half

In recent runs of NOAA's maps one is held back and learned from the ones three hours either side, WTD's GFS estimate at all three
times and what goes into it (middle_inputs). The site's own gap is half as wide, for which NOAA has nothing to learn from; --score
therefore also uses a model learned six hours either side on maps three hours either side, which is the same step. As with
tools/learn_between.py the published model (WTD_SITE) is taken over for a week.
"""
import gzip
import json
import os
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime, timedelta, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(HERE, "..")]
import numpy as np  # noqa: E402

import gtg_route as g  # noqa: E402
import learn_between as lb  # noqa: E402

CODE = 1                # raise it when what goes into the model changes, so the published one isn't taken over
HOURS = (9, 21, 33)     # the maps held back
LEVELS = [fl for fl in g.MIDDLE_LEVELS if fl in g.WAFS_LEVELS]
TREES = 150
ROWS = 60000            # places learned from per map and level
say = lb.say


def cases(run, hour, gap, off, rows):
    """[(level, places, inputs, official EDR)] of one map held back; rows: how many places to take, None for all."""
    a, m, b = (off[h] for h in (hour - gap, hour, hour + gap))
    got = [g.fetch_between(run, h, {fl: g.LEVEL_HPA[fl] for fl in LEVELS}, parts=h == hour) for h in (hour - gap, hour, hour + gap)]
    est = g.fit_middle([x[0] for x in got], a, b)
    sums = [g.flow_sum(np.stack([np.rint(x[fl] * 100) for fl in g.WAFS_LEVELS]), range(len(g.WAFS_LEVELS))) for x in (a, b)]
    way, rng, out = g.flow_pixels(np.rint(g.flow(*sums) * 16) / 16), np.random.default_rng(hour), []
    for fl in LEVELS:
        X = g.middle_inputs(a, b, way, est, got[1][1], fl)
        n = np.flatnonzero(lb.AREA > 0)[::3] if rows is None else rng.choice(X.shape[0], rows, replace=False, p=lb.AREA / lb.AREA.sum())
        out.append((fl, n, X[n], m[fl].ravel()[n]))
    return out


def gather(want, step, rows, gaps=(3,), hours=HOURS):
    """{run: {gap: cases}} of the newest runs, step hours apart."""
    now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    run, got, all_h = now - timedelta(hours=now.hour % 6 + 6), {}, sorted({h + k * q for h in hours for q in gaps for k in (-1, 0, 1)})
    with ProcessPoolExecutor(3) as ex:
        for _ in range(want + 4):
            off = lb.official(run, all_h)
            if off:
                got[run] = {q: [ex.submit(cases, run, h, q, {x: off[x] for x in (h - q, h, h + q)}, rows) for h in hours] for q in gaps}
            if len(got) == want:
                break
            run -= timedelta(hours=step)
        out = {}
        for r, by in got.items():
            try:
                out[r] = {q: [c for f in fs for c in f.result()] for q, fs in by.items()}
                say(f"run {r:%d %b %HZ} read")
            except Exception as e:
                say(f"run {r:%d %b %HZ}: {type(e).__name__} {e}")
    return out


def teach(runs, gap):
    c = [c for r in runs.values() for c in r[gap]]
    return lb.teach(np.concatenate([x[2] for x in c]), np.concatenate([x[3] for x in c]), TREES, 63)


def score():
    runs = gather(int(sys.argv[2]) if len(sys.argv) > 2 else 8, 30, None, (3, 6), (12, 27))
    order = sorted(runs)
    old, new = order[:len(order) // 2], order[len(order) // 2:]
    rng, some, SC = np.random.default_rng(2), {}, {}
    for r in old:
        some[r] = {q: [(fl, n, x[k], t[k]) for fl, n, x, t in cs for k in [rng.choice(len(t), ROWS, replace=False, p=lb.AREA[n] / lb.AREA[n].sum())]] for q, cs in runs[r].items()}
    three, six = teach(some, 3), teach(some, 6)
    say('learned')

    def add(name, f, t, w):
        s = SC.setdefault(name, np.zeros((2, 3)))
        for c, thr in enumerate((.1399, .1999)):
            a, b = f >= thr, t >= thr
            s[c] += w[a & b].sum(), w[a & ~b].sum(), w[b & ~a].sum()
    for r in new:
        for q in (3, 6):
            for fl, n, x, t in runs[r][q]:
                add(f"{q} h either side: without", x[:, 0], t, lb.AREA[n])
                for name, m in (("learned at 3 h", three), ("learned at 6 h", six)):
                    add(f"{q} h either side: {name}", g.middle_level(m, x), t, lb.AREA[n])
    print("light or worse | moderate or worse")
    for n, s in sorted(SC.items()):
        print(n.ljust(40), "  |  ".join(f"finds {100 * h / (h + m):5.1f} right {100 * h / (h + f):5.1f} overlap {100 * h / (h + f + m):5.1f} area {100 * (h + f) / (h + m):4.0f}%" for h, f, m in s), flush=True)


def due(data):
    """Whether the model is missing or old, or NOAA's newest run is all there and has maps with none half way after them."""
    def read(name):
        try:
            with open(os.path.join(data, name)) as f:
                return json.load(f)
        except OSError:
            return {}
    ix, t = read("middle/index.json"), read("wafs/index.json").get("times") or []
    if ix.get("code") != CODE or time.time() - ix["made"] >= lb.KEEP_S:
        return True
    whole = bool(t) and t[-1]["run"] == max(x["run"] for x in t) and all(x.get("storms") for x in t)
    return whole and any("mid" not in a and g.parse_utc(b["utc"]) - g.parse_utc(a["utc"]) == timedelta(hours=3) for a, b in zip(t, t[1:]))


def main(out):
    os.makedirs(out, exist_ok=True)
    site, now = os.environ.get("WTD_SITE", "").rstrip("/"), time.time()
    try:
        ix = json.loads(g.http_get(f"{site}/data/middle/index.json", timeout=30, tries=2)) if site else {}
        if ix.get("code") == CODE and (now - ix["made"] < lb.KEEP_S or g.middles_wait()) and g.site_file(site, "middle", "model.txt.gz", out, lambda b: bool(gzip.decompress(b))):
            with open(os.path.join(out, "index.json"), "w") as f:
                json.dump(ix, f)
            return say(f"the published model, learned {(now - ix['made']) / 86400:.1f} days ago")
    except Exception as e:
        say(f"no published model: {e}")
    if g.middles_wait():
        return say("left to the next refresh")
    runs = gather(8, 18, ROWS)
    if len(runs) < 4:
        raise SystemExit("not enough runs to learn from")
    m, cuts = teach(runs, 3)
    text = gzip.compress(m.model_to_string().encode(), mtime=0)
    with open(os.path.join(out, "model.txt.gz"), "wb") as f:
        f.write(text)
    with open(os.path.join(out, "index.json"), "w") as f:
        json.dump({"code": CODE, "made": int(now), "inputs": list(g.MIDDLE_INPUTS), "cuts": cuts, "runs": [f"{r:%Y-%m-%dT%HZ}" for r in sorted(runs)]}, f)
    say(f"learned from {len(runs)} runs, {len(text) // 1000} KB")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    if sys.argv[1] == "--due":
        sys.exit(0 if due(sys.argv[2]) else 1)
    score() if sys.argv[1] == "--score" else main(sys.argv[1])
