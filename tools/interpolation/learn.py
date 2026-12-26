"""How far the gaps between NOAA's maps can be filled at all, and whether a model learned from the maps does it better than the
site's rules. For recent runs: the official maps and WTD's GFS estimate with its predictors, an hour apart by three.
Prints, light or worse | moderate or worse, on 0.5 degree cells between 70S and 70N, by area:
  CEILING  the official map against NOAA's own run six hours before for the same moment, and against itself a pixel (40 km) over
  TIME     maps held back 3 h and 6 h from the ones used, so the site's real 1.5 h can be judged from the way it goes
  HEIGHT   levels held back, by how far off the ones used are
Models are trained on some runs and scored on the others.

    python tools/interpolation/learn.py [runs]
"""
import json
import os
import sys
import time
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
import numpy as np  # noqa: E402

import gtg_route as G  # noqa: E402

FLS = (240, 270, 300, 340, 390, 450)
HPA = dict(zip(FLS, (400, 350, 300, 250, 200, 150)))
HOURS = (12, 15, 18, 21, 24, 27, 30)
G.WIND_HPA = list(range(125, 451, 25))
LA, LO = np.arange(-74.75, 75, .5), np.arange(-179.75, 180, .5)          # the flow's grid
ROW, COL = G.wafs_pixels(LA, LO)
IN = np.abs(LA) < 70
AREA = np.repeat(np.cos(np.radians(LA[IN]))[:, None], len(LO), 1).astype("float32").ravel()
NP = len(G.PREDICTORS)
T0 = time.time()
say = lambda *a: print(f"[{time.time() - T0:4.0f} s]", *a, flush=True)
grid = lambda p: p[np.ix_(ROW, COL)]


def official(run, hours):
    with ThreadPoolExecutor(3) as ex:
        got = list(ex.map(lambda f: G.fetch_wafs_levels(run, f), hours))
    return None if any(g is None for g in got) else {f: np.stack([g[fl] for fl in FLS]).astype("float32") for f, g in zip(hours, got)}


def estimate(run, fhr):
    """The estimate and its predictors at the six levels on the maps' pixels, then on the cells: (levels, 1 + predictors, rows, columns)."""
    import tempfile
    base = G.GFS_MIRRORS[0].format(ymd=run.strftime("%Y%m%d"), hh=run.strftime("%H"))
    with tempfile.TemporaryDirectory() as tmp:
        pairs = []
        for t in G.GFS_FILES:
            pairs += G.fetch_gfs_file(base + t.format(hh=run.strftime("%H"), fhr=fhr), G.Window(-90, 90, 0, 359.75), tmp)
    edr, _, feats = G.gfs_hour_fields(pairs, want_predictors=True)
    out = np.empty((len(FLS), 3 + NP, len(LA), len(LO)), "float32")
    for i, p in enumerate(HPA.values()):
        up = edr[p].lats[0] > edr[p].lats[-1]
        on = lambda a: G.gfs_on_wafs(np.nan_to_num(a if up else a[::-1])[:, :1440])
        e = on(edr[p].data)
        out[i, 0], out[i, 1], out[i, 2] = grid(e), grid(G.smooth(e, 3)), grid(G.smooth(e, 7))
        for k in range(NP):
            out[i, 3 + k] = grid(on(feats[p][k].astype("float32")))
    return out


# ---------- scores
SC = {}


def score(name, f, t):
    """f, t: cells inside 70S to 70N; f may be a pair of masks (light, moderate)."""
    s = SC.setdefault(name, np.zeros((2, 3)))
    for c, thr in enumerate((.1399, .1999)):
        a, b = (f[c] if isinstance(f, tuple) else f >= thr), t >= thr
        s[c] += AREA[a & b].sum(), AREA[a & ~b].sum(), AREA[b & ~a].sum()


def show(part):
    for n, s in SC.items():
        if n.startswith(part):
            print(n.ljust(52), "  |  ".join(f"finds {100 * h / (h + m):5.1f} right {100 * h / (h + f):5.1f} overlap {100 * h / (h + f + m):5.1f} area {100 * (h + f) / (h + m):4.0f}%" for h, f, m in s), flush=True)


# ---------- the site's own ways
def bil(f, x, y):
    ny, nx = f.shape
    y = np.clip(y, 0, ny - 1.001); x0, y0 = np.floor(x).astype(int), np.floor(y).astype(int); a, b = x - x0, y - y0
    X, X1 = x0 % nx, (x0 + 1) % nx
    return (f[y0, X] * (1 - a) + f[y0, X1] * a) * (1 - b) + (f[y0 + 1, X] * (1 - a) + f[y0 + 1, X1] * a) * b


YY, XX = np.meshgrid(np.arange(len(LA), dtype=float), np.arange(len(LO), dtype=float), indexing="ij")


def flow_cells(F):
    """The flow read on every cell, in cells."""
    y, x = (LA + G.FLOW_LAT) / G.FLOW_NODE - .5, (LO + 180) / G.FLOW_NODE - .5
    yy, xx = np.meshgrid(np.clip(y, 0, F.shape[0] - 1), x, indexing="ij")
    return [bil(F[..., c], xx, yy) * 2 for c in (0, 1)]


def moved(A, B, w, uv):
    return bil(A, XX - uv[0] * w, YY - uv[1] * w), bil(B, XX + uv[0] * (1 - w), YY + uv[1] * (1 - w))


calm = lambda a: np.where(a > 0, a, G.CALM)
page = lambda a, b, w: a * (1 - w) + b * w + .6 * w * (1 - w) * np.abs(a - b)
flat = lambda a: a[IN].ravel()


def around(a, r=1):
    """The largest and the mean of the cells round each one."""
    s = [np.roll(np.pad(a, ((r, r), (0, 0)), mode="edge"), k, 1)[r + j:r + j + a.shape[0]] for j in range(-r, r + 1) for k in range(-r, r + 1)]
    return np.max(s, 0), np.mean(s, 0)


# ---------- the models
def fit(X, y, thr):
    from sklearn.ensemble import HistGradientBoostingClassifier
    return HistGradientBoostingClassifier(max_iter=150, learning_rate=.1, max_leaf_nodes=63, min_samples_leaf=100, l2_regularization=1., early_stopping=False).fit(X, y >= thr)


def learned(name, make, runs, keys, rng=np.random.default_rng(1), drop=()):
    """make(run, key) -> (rows, target); half the runs teach the other half and the other way round."""
    halves = [runs[::2], runs[1::2]]
    for k in (0, 1):
        X, y = [], []
        for r in halves[k]:
            for q in keys:
                a, t = make(r, q); n = rng.random(len(t)) < min(1, 1.2e6 / (len(halves[k]) * len(keys) * len(t)))
                X.append(np.delete(a, drop, 1)[n] if len(drop) else a[n]); y.append(t[n])
        X, y = np.concatenate(X), np.concatenate(y); ms = [fit(X, y, thr) for thr in (.1399, .1999)]
        cut = []                                       # the chance from which a cell counts as rough: gives the true area on the runs learned from
        for m, thr in zip(ms, (.1399, .1999)):
            p = m.predict_proba(X[::7])[:, 1]; cut.append(np.quantile(p, 1 - np.mean(y[::7] >= thr)))
        for r in halves[1 - k]:
            for q in keys:
                a, t = make(r, q); a = np.delete(a, drop, 1) if len(drop) else a
                score(name + (q[2] if len(q) > 2 else ""), tuple(m.predict_proba(a)[:, 1] >= c for m, c in zip(ms, cut)), t)
    say(name, "done")


def main(want=6):
    now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    run, OFF, EST, FIT, runs = now - timedelta(hours=now.hour % 6 + 6), {}, {}, {}, []
    with ProcessPoolExecutor(4) as ex:
        for _ in range(12):
            off = official(run, HOURS)
            if off is not None:
                px = np.stack([off[f] for f in HOURS])
                est = np.stack(list(ex.map(estimate, [run] * len(HOURS), HOURS)))
                OFF[run] = {f: np.stack([grid(p) for p in off[f]]) for f in HOURS}
                FIT[run] = G.fit_to_official(est[:, :, 0].ravel(), np.stack([OFF[run][f] for f in HOURS]).ravel())
                est[:, :, :3] = G.rescale_values(est[:, :, :3], FIT[run])
                EST[run] = dict(zip(HOURS, est)); runs.append(run)
                older = official(run - timedelta(hours=6), (18, 24))
                for f in (12, 18):
                    for i in range(len(FLS)):
                        p, t = px[HOURS.index(f), i], flat(OFF[run][f][i])
                        if older:
                            score(f"CEILING NOAA's run 6 h before, same moment", flat(grid(older[f + 6][i])), t)
                        score("CEILING the same map 1 pixel over", flat(grid(np.roll(p, 1, 1))), t)
                        score("CEILING WTD's estimate alone", flat(EST[run][f][i, 0]), t)
                say(f"run {run:%d %b %HZ} read")
            if len(runs) == want:
                break
            run -= timedelta(hours=18)
    if len(runs) < 2:
        raise SystemExit("not enough runs")
    show("CEILING")

    # ---------- heights
    def height(r, q):
        f, i = q[0], q[1]; o, e = OFF[r][f], EST[r][f]; lo, hi = o[i - 1], o[i + 1]; w = (FLS[i] - FLS[i - 1]) / (FLS[i + 1] - FLS[i - 1])
        G.BETWEEN_GAIN, s = .75, e[:, 1]
        full = lambda a, b: np.where(a > 0, a, np.minimum(b, G.WAFS_MIN - .01))
        v = full(lo, s[i - 1]) * (1 - w) + full(hi, s[i + 1]) * w + .75 * (s[i] - s[i - 1] * (1 - w) - s[i + 1] * w)
        c = [v, lo, hi, *around(lo), *around(hi), *around(calm(lo) * (1 - w) + calm(hi) * w, 2), *around(e[i, 0], 1), *(e[j, k] for j in (i - 1, i, i + 1) for k in range(3)), *e[i, 3:],
             o[max(i - 2, 0)], o[min(i + 2, 5)], *(e[i, 3 + k] - e[j, 3 + k] for j in (i - 1, i + 1) for k in range(8)), np.full_like(lo, w), np.full_like(lo, FLS[i + 1] - FLS[i - 1]), np.repeat(LA[:, None], len(LO), 1)]
        return np.stack([flat(a) for a in c], 1).astype("float32"), flat(o[i])
    KH = [(f, i, f" {FLS[i - 1]}-{FLS[i]}-{FLS[i + 1]}") for f in (12, 18, 24, 30) for i in (1, 2, 3, 4)]
    for r in runs:
        for q in KH:
            X, t = height(r, q); score("HEIGHT site" + q[2], X[:, 0], t); i = q[1]; w = (FLS[i] - FLS[i - 1]) / (FLS[i + 1] - FLS[i - 1])
            score("HEIGHT line" + q[2], calm(X[:, 1]) * (1 - w) + calm(X[:, 2]) * w, t)
    learned("HEIGHT learned", height, runs, KH); show("HEIGHT")

    # ---------- times
    flows = {}

    def uv(r, a, b):
        if (r, a, b) not in flows:
            s = [G_sum(OFF[r][h]) for h in (a, b)]; flows[r, a, b] = flow_cells(G.flow(*s))
        return flows[r, a, b]

    def G_sum(o):
        v = np.maximum(np.round(o * 100) - G.CALM * 100, 0).sum(0); return v.reshape(150, 2, 360, 2).mean((1, 3))

    def when(r, q, gfs=True):
        (a, m, b), i = q[0], q[1]; A, B = OFF[r][a][i], OFF[r][b][i]; d = uv(r, a, b); x, y = moved(calm(A), calm(B), .5, d); v = page(x, y, .5)
        ea, em, eb = (EST[r][h][i] for h in (a, m, b)); s = moved(ea[1], eb[1], .5, d); z = v + .5 * (em[1] - (s[0] + s[1]) / 2)
        o = OFF[r]; nb = [moved(calm(o[a][j]), calm(o[b][j]), .5, d) for j in (max(i - 1, 0), min(i + 1, 5))]
        c = [v, z, x, y, A, B, *around(x), *around(y), *around(v, 2), *(page(*n, .5) for n in nb), *around(em[0], 1), *s, *(e[k] for e in (ea, em, eb) for k in range(3)), *em[3:], np.repeat(LA[:, None], len(LO), 1), np.full_like(A, FLS[i])]
        return np.stack([flat(k) for k in c], 1).astype("float32"), flat(o[m][i])
    for gap in (3, 6):
        KT = [((m - gap, m, m + gap), i, f" {gap} h either side") for m in ((15, 21, 27) if gap == 3 else (18, 21, 24)) for i in (1, 3, 4)]
        for r in runs:
            for q in KT:
                X, t = when(r, q); score("TIME fade" + q[2], (X[:, 4] == 0) * .06 + X[:, 4] / 2 + (X[:, 5] == 0) * .06 + X[:, 5] / 2, t)
                score("TIME site" + q[2], X[:, 0], t); score("TIME site + half GFS" + q[2], X[:, 1], t)
        learned("TIME learned with GFS between", when, runs, KT)
        if gap == 3:
            learned("TIME learned, maps only", when, runs, KT, drop=[1] + list(range(14, 14 + 2 + 2 + 9 + NP)))
    show("TIME")


if __name__ == "__main__":
    main(*map(int, sys.argv[1:2]))
