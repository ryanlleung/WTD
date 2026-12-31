"""Offline tests for gtg_route.py (no network, no eccodes needed).

Run:  python -m pytest tests   or   python tests/test_gtg_route.py
"""
import glob
import gzip
import json
import math
import os
import re
import tempfile
import sys
from datetime import datetime, timedelta, timezone

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "tools"))
import gtg_route as g  # noqa: E402

LISTING = """
<a href="gfs.t06z.wafs_0p25.f006.grib2">gfs.t06z.wafs_0p25.f006.grib2</a>
<a href="gfs.t06z.wafs_0p25.f006.grib2.idx">idx</a>
<a href="gfs.t06z.wafs_0p25_unblended.f006.grib2">x</a>
<a href="gfs.t06z.wafs_0p25.f007.grib2">x</a>
<a href="WAFS_0p25_blended_2026121106f09.grib2">x</a>
<a href="gfs.t06z.pgrb2.0p25.f006">x</a>
"""

IDX = """1:0:d=2026121106:EDPARM:150 mb:6 hour fcst:
2:1000:d=2026121106:EDPARM:200 mb:6 hour fcst:
3:2500:d=2026121106:ICESEV:500 mb:6 hour fcst:
4:3000:d=2026121106:CBHE:entire atmosphere:6 hour fcst:
5:3600:d=2026121106:EDPARM:250 mb:6 hour fcst:
"""


def test_listing_prefers_consolidated_and_blended():
    files = g.parse_listing(LISTING)
    assert files[6] == "gfs.t06z.wafs_0p25.f006.grib2"
    assert files[7] == "gfs.t06z.wafs_0p25.f007.grib2"
    assert files[9] == "WAFS_0p25_blended_2026121106f09.grib2"
    assert len(files) == 3


def test_idx_ranges_and_selection():
    recs = g.parse_idx(IDX)
    assert [r.end for r in recs] == [999, 2499, 2999, 3599, None]
    import re
    edr, cb = g.pick_records(recs, re.compile("EDPARM|EDR|TURB", re.I), re.compile("^CB", re.I))
    assert [r.level for r in edr] == ["150 mb", "200 mb", "250 mb"]
    assert [r.var for r in cb] == ["CBHE"]
    assert g.merged_ranges(edr) == [(0, 2499), (3600, None)]


def test_hours_and_coverage():
    hrs = list(range(6, 25)) + [27, 30, 33, 36]
    assert g.select_hours(hrs, 10.3, 19.3) == list(range(10, 21))
    assert g.coverage(hrs, 10.3, 19.3) == 1.0
    assert g.coverage(hrs, 30, 40) < 1.0
    assert g.select_hours(hrs, 30.5, 34) == [30, 33, 36]


def test_pressure_to_flight_level():
    assert abs(g.hpa_to_fl(250) - 340) < 3
    assert abs(g.hpa_to_fl(200) - 386) < 3
    assert abs(g.hpa_to_fl(300) - 300) < 3


def test_track_and_profile():
    trk = g.build_track((-33.95, 151.18), (22.31, 113.92), 540, 5, 370, 25, 30)
    assert trk[0]["t"] == 0 and trk[-1]["t"] == 540
    assert trk[0]["fl"] == 0 and trk[-1]["fl"] == 0
    assert max(p["fl"] for p in trk) == 370
    mid = trk[len(trk) // 2]
    assert -10 < mid["lat"] < 0 and 125 < mid["lon"] < 135


def test_crop_wraps_and_samples():
    # global 1-degree grid, value = longitude so we can check the crop picks the right columns
    lats = np.linspace(90, -90, 181)
    lons = np.arange(360.0)
    grid = np.tile(lons, (181, 1))
    win = g.Window(-5, 5, 350, 370)  # straddles 0/360
    crop = g.crop_grid(grid, 90, -90, 0, 1.0, win)
    assert crop.data.shape == (11, 21)
    assert crop.data[0, 0] == 350 and crop.data[0, -1] == 10
    assert g.corridor_max(crop, 0, 359.0, 0) == 359
    assert g.corridor_max(crop, 0, -1.0, 0) == 359  # same place, other longitude convention


def test_sample_track_blends_in_time():
    trk = g.build_track((-10, 130), (10, 120), 120, 10, 350, 20, 20)
    win = g.route_window(trk)
    grid0 = np.full((181, 360), 0.1)
    grid1 = np.full((181, 360), 0.3)
    c0 = g.crop_grid(grid0, 90, -90, 0, 1.0, win)
    c1 = g.crop_grid(grid1, 90, -90, 0, 1.0, win)
    dep = datetime(2026, 12, 12, 12, tzinfo=timezone.utc)
    fields = {dep: {250.0: c0, 200.0: c0}, dep + timedelta(hours=2): {250.0: c1, 200.0: c1}}
    levels, pts = g.sample_track(trk, dep, fields, {}, 40)
    assert levels == [250.0, 200.0]
    assert pts[0]["edr"] == [0.1, 0.1]
    assert math.isclose(pts[6]["edr"][0], 0.2, abs_tol=1e-3)  # t=60 min, halfway
    assert pts[-1]["edr"] == [0.3, 0.3]
    assert pts[3]["cb"] is None


def test_deformation_of_known_flows():
    lats = np.linspace(10, -10, 81)
    lons = np.linspace(100, 120, 81)
    y = np.radians(lats)[:, None] * 6.371e6 + 0 * lons[None, :]
    a = 2e-5
    shear = g.deformation(a * y, 0 * y, lats, lons)           # u = a*y: pure shearing deformation
    assert np.allclose(shear, a, rtol=1e-3)
    x = np.radians(lons)[None, :] * 6.371e6 + 0 * lats[:, None]
    solid = g.deformation((-a * y)[38:43], (a * x)[38:43], lats[38:43], lons)   # rotation near the equator: none
    assert np.all(np.abs(solid[:, 1:-1]) < a * 2e-3)


def _layers(n=41):
    """Three levels of a sheared flow: u = a*y + 10 m/s per level, uniform potential-temperature lapse."""
    lats, lons = np.linspace(5, -5, n), np.linspace(100, 110, n)
    y = np.radians(lats)[:, None] * 6.371e6 + 0 * lons[None, :]
    a = 2e-5
    levs = (200.0, 225.0, 250.0)
    u = {p: a * y + 10 * k for k, p in enumerate(reversed(levs))}
    v = {p: 0 * y for p in levs}
    t = {p: np.full(y.shape, 330.0 - 0.004 * g.hpa_to_m(250) + 0.004 * g.hpa_to_m(p)) / (1000 / p) ** 0.2857 for p in levs}
    return lats, lons, u, v, t, a


def test_cat_indices_on_a_known_flow():
    lats, lons, u, v, t, a = _layers()
    assert g.cat_indices(u, v, t, 200.0, lats, lons) is None      # no level above
    assert g.cat_indices(u, v, t, 300.0, lats, lons) is None      # level not there
    ind = g.cat_indices(u, v, t, 225.0, lats, lons)
    shear = 20 / (g.hpa_to_m(200) - g.hpa_to_m(250))
    assert np.allclose(ind["ellrod1"], a * shear, rtol=1e-3)
    f = 2 * 7.292e-5 * np.sin(np.radians(lats))[:, None]
    assert np.allclose(ind["brown2"], np.sqrt(0.3 * (f - a) ** 2 + a ** 2) * shear ** 2 + 0 * lons, rtol=1e-3)
    assert np.all(ind["frontRi"] < 1e-12)                         # no horizontal temperature gradient
    assert set(ind) == set(g.INDEX_STATS)


def test_edr_scales():
    typical = {n: np.array([math.exp(m)]) for n, (m, sd) in g.INDEX_STATS.items()}
    assert math.isclose(float(g.cat_edr(typical)[0]), math.exp(g.CAT_FIT[0]), rel_tol=1e-6)   # median index -> median EDR
    strong = {n: np.array([math.exp(m + 2 * sd)]) for n, (m, sd) in g.INDEX_STATS.items()}
    assert 0.12 < float(g.cat_edr(strong)[0]) < 0.25              # the top few percent sit around light to moderate
    huge = {n: np.array([1e9]) for n in g.INDEX_STATS}
    assert float(g.cat_edr(huge)[0]) <= g.EDR_MAX
    h = np.zeros((9, 9)); h[4, 4] = 2500.0
    rough = g.terrain_roughness(h)
    assert rough.shape == h.shape and rough[0, 0] == 0 and rough[4, 4] > 400
    m = g.mwt_edr(rough, np.full(h.shape, 25.0))
    assert m[0, 0] == 0 and 0.05 <= m[4, 4] < 0.6                 # none over flat ground, some over the peak
    assert np.all(g.mwt_edr(rough, np.zeros(h.shape)) == 0)       # no wind, no waves


def test_gfs_hours_and_records():
    assert g.gfs_hours(89.3, 98.3) == [87, 90, 93, 96, 99]
    assert g.gfs_hours(-2.0, 7.0) == [0, 3, 6, 9]
    idx = """1:0:d=2026120818:UGRD:250 mb:90 hour fcst:
2:100:d=2026120818:VGRD:250 mb:90 hour fcst:
3:200:d=2026120818:ABSV:250 mb:90 hour fcst:
4:300:d=2026120818:TMP:250 mb:90 hour fcst:
5:400:d=2026120818:UGRD:850 mb:90 hour fcst:
6:500:d=2026120818:UGRD:700 mb:90 hour fcst:
7:600:d=2026120818:HGT:surface:90 hour fcst:
8:700:d=2026120818:TMP:surface:90 hour fcst:
9:800:d=2026120818:PRES:convective cloud top level:90 hour fcst:
10:900:d=2026120818:TCDC:convective cloud layer:90 hour fcst:
11:1000:d=2026120818:TCDC:convective cloud layer:84-90 hour ave fcst:
"""
    recs = g.pick_gfs_records(g.parse_idx(idx))
    assert [(r.var, r.level) for r in recs] == [
        ("UGRD", "250 mb"), ("VGRD", "250 mb"), ("TMP", "250 mb"), ("UGRD", "700 mb"), ("HGT", "surface"),
        ("PRES", "convective cloud top level"), ("TCDC", "convective cloud layer")]
    assert g.merged_ranges(recs) == [(0, 199), (300, 399), (500, 699), (800, 999)]


def test_gfs_hour_fields_makes_edr_and_storm_strip():
    win = g.Window(-5, 5, 100, 110)
    shape = (181, 360)
    crop = lambda val: g.crop_grid(np.full(shape, float(val)), 90, -90, 0, 1.0, win)
    rec = lambda var, lev: g.Rec("1", 0, None, var, lev, "")
    top = np.full(shape, np.nan); top[90, 105] = 20000.0; top[91, 105] = 60000.0   # Pa
    hgt = np.zeros(shape); hgt[92, 103] = 3000.0
    pairs = [(rec("UGRD", f"{p} mb"), crop(u)) for p, u in ((200, 30), (225, 20), (250, 10), (700, 30))]
    pairs += [(rec("VGRD", f"{p} mb"), crop(0)) for p in (200, 225, 250, 700)]
    pairs += [(rec("TMP", f"{p} mb"), crop(220)) for p in (200, 225, 250)]
    pairs += [(rec("HGT", "surface"), g.crop_grid(hgt, 90, -90, 0, 1.0, win)),
              (rec("PRES", "convective cloud top level"), g.crop_grid(top, 90, -90, 0, 1.0, win)),
              (rec("TCDC", "convective cloud layer"), crop(80))]
    edr, cb = g.gfs_hour_fields(pairs)
    assert sorted(edr) == [225.0]                 # only the level with neighbours above and below
    assert edr[225.0].data.shape == (11, 11)
    flat, peak = g.corridor_max(edr[225.0], 4, 108, 0), g.corridor_max(edr[225.0], -2, 103, 0)
    assert peak > flat and peak >= 0.05           # mountain-wave term over the peak
    assert math.isclose(g.corridor_max(cb, 0, 105, 0), 0.8, abs_tol=1e-6)   # deep cloud
    assert g.corridor_max(cb, -1, 105, 0) == 0    # shallow cloud doesn't count
    assert g.corridor_max(cb, 3, 102, 0) == 0     # no convective cloud


def test_route_points_and_sampling():
    a, b = (-33.95, 151.18), (22.31, 113.92)
    route = g.build_route(a, b)
    assert abs(g.gc_km(a, b) / (len(route) - 1) - 60) < 1
    assert math.isclose(route[0]["lat"], a[0]) and math.isclose(route[-1]["lon"], b[1])
    win = g.route_window(route)
    grid = np.tile(np.arange(360.0) / 1000, (181, 1))                    # value = longitude / 1000
    crop = g.crop_grid(grid, 90, -90, 0, 1.0, win)
    rows, cbs = g.sample_route(route, {250.0: crop}, None, [300.0, 250.0], 0)
    assert len(rows) == len(route) and cbs == [None] * len(route)
    assert rows[0] == [None, 0.15] and rows[-1] == [None, 0.11]           # level without data, then 151E and 114E
    rows, cbs = g.sample_route(route[:2], {250.0: crop}, crop, [250.0], 0)
    assert cbs[0] == 0.15


def test_official_map_colours_and_geometry():
    assert g.ramp_value((255, 255, 255), g.WAFS_EDR_RAMP) == 0
    for rgb, v in (((204, 255, 153), 14), ((204, 255, 0), 20), ((224, 234, 0), 24), ((255, 204, 0), 30), ((255, 0, 0), 60), ((77, 0, 0), 100)):
        assert abs(g.ramp_value(rgb, g.WAFS_EDR_RAMP) - v) < 0.3, rgb
    assert g.ramp_value((0, 0, 255), g.WAFS_EDR_RAMP) is None            # not on the scale: refuse to guess
    row, col = g.wafs_pixels([75.9, 0.0, -75.9, 80.0], [-179.9, 0.0, 179.9, 190.0])
    assert list(row) == [0, 300, 599, -1]                                # equator in the middle, nothing past 76 N
    assert list(col) == [0, 450, 899, 24]                                # 190 E is 170 W
    img = np.zeros((600, 900), "float32"); img[300, 450] = 30
    grid = g.wafs_on_grid(img, [-0.1, 80.0], [0.1, 10.0])
    assert grid[0, 0] == 30 and grid[0, 1] == 0 and np.isnan(grid[1, 0])


def test_blend_official_with_estimate():
    lats, lons = np.array([0.0, 1.0]), np.array([100.0, 101.0])
    est = {p: g.Crop(lats, lons, np.full((2, 2), e, "float32")) for p, e in ((300.0, 0.30), (250.0, 0.08))}
    w300 = np.array([[0.25, 0.0], [0.0, np.nan]]); w340 = np.array([[0.0, 0.0], [0.17, np.nan]])
    out = g.blend_official(est, {300: w300, 340: w340})
    a, b = out[300.0].data, out[250.0].data                              # FL301 and FL340
    assert math.isclose(a[0, 0], 0.25, abs_tol=0.005)                    # official value wins
    assert math.isclose(a[0, 1], 0.13, abs_tol=0.005)                    # estimate held below what the map would show
    assert math.isclose(b[0, 0], 0.08, abs_tol=0.005) and math.isclose(b[1, 0], 0.17, abs_tol=0.005)
    assert math.isclose(b[1, 1], 0.08, abs_tol=0.005)                    # outside the map: the estimate as it is


def test_fit_to_official_matches_distributions():
    rng = np.random.default_rng(1)
    est = np.exp(rng.normal(-2.7, 0.4, 40000))
    off = np.exp(0.3 + 0.9 * np.log(est)); off[off < g.WAFS_MIN] = 0     # the maps are blank below 0.14
    a, b = g.fit_to_official(est, off)
    assert abs(a - 0.3) < 0.08 and abs(b - 0.9) < 0.05
    assert g.fit_to_official(est[:100], off[:100]) == g.EST_TO_WAFS      # too little to fit: keep the default
    c = g.rescale({250.0: g.Crop([0.0], [0.0], np.array([[0.1]], "float32"))}, (a, b))[250.0].data[0, 0]
    assert math.isclose(c, math.exp(a + b * math.log(0.1)), rel_tol=1e-4)


def test_predictors_and_training_rows():
    lats, lons = np.arange(-10, 10.1, 0.5), np.arange(100, 130.1, 0.5)
    yy, xx = np.meshgrid(lats, lons, indexing="ij")
    levs = [200.0, 225.0, 250.0, 275.0, 300.0]
    u = {p: 20 + (300 - p) * 0.2 + yy for p in levs}
    v = {p: 0.3 * xx for p in levs}
    t = {p: 220 + (p - 200) * 0.25 + 0.1 * yy for p in levs}
    parts = g.cat_parts(u, v, t, 250.0, lats, lons)
    assert g.cat_parts(u, v, t, 200.0, lats, lons) is None           # no level above
    assert set(g.cat_indices(u, v, t, 250.0, lats, lons)) == set(g.INDEX_STATS)
    f = g.predictors(parts, 250.0, lats, 0.0, 0.0)
    assert f.shape == (len(g.PREDICTORS), len(lats), len(lons)) and np.isfinite(f).all()
    assert f[g.PREDICTORS.index("level")].max() == 250 and f[g.PREDICTORS.index("latitude")].min() == 0
    off = np.full(yy.shape, 0.2); off[0, 0] = np.nan                   # one point outside the map
    X, y = g.learn_rows({250.0: f}, {340: off, 140: off}, step=2)     # FL140 has no estimate level near it
    assert X.shape == (y.size, len(g.PREDICTORS)) and y.size == yy[::2, ::2].size - 1


def test_model_output_to_edr():
    a = np.zeros((5, 5)); a[2, 2] = 9
    assert math.isclose(g.smooth(a)[2, 2], 1) and math.isclose(g.smooth(a)[0, 0], 0) and g.smooth(a).shape == a.shape
    rng = np.random.default_rng(2)
    pred = rng.normal(-2.4, 0.3, 50000)
    off = np.round(np.exp(pred + 0.5) / 0.02) * 0.02; off[off < g.WAFS_MIN] = 0
    edr = g.apply_map(pred, g.quantile_map(pred, off))
    for thr in (0.14, 0.2, 0.3):                                      # the same share of rough air as the official
        assert abs(np.mean(edr >= thr) - np.mean(off >= thr)) < 0.01
    low = edr[edr < g.WAFS_MIN]
    assert low.max() <= g.WAFS_MIN - 0.01 + 1e-9 and low.min() > 0     # graded below what the maps show
    assert g.skill(edr, off, 0.2)[0] > 0.9 and g.skill(edr[:10], off[:10], 0.2) is None


def test_learned_estimate():
    try:
        import sklearn  # noqa: F401
    except ImportError:
        return                                                        # optional: without it the formula is used
    rng = np.random.default_rng(3)
    rows = []
    for i in range(8):
        f = rng.normal(0, 1, (len(g.PREDICTORS), 60, 80)).astype("float32")
        off = np.round(np.exp(-2.3 + 0.45 * f[0] + 0.25 * f[3]) / 0.02) * 0.02; off[off < g.WAFS_MIN] = 0
        formula = np.exp(-2.3 + 0.3 * f[1])                            # an estimate that knows nothing useful
        rows.append((None, None, [(f, off, formula)]) if i % 4 == 2 else
                    (f.reshape(len(g.PREDICTORS), -1).T, off.ravel(), None))
    quiet, g.log = g.log, lambda *a: None
    try:
        state = {"rows": rows, "fit": g.EST_TO_WAFS, "learn_dirty": True}
        model = g.learn_estimate(state)
        assert g.learn_estimate({"rows": rows[:3], "fit": g.EST_TO_WAFS, "learn_dirty": True}) is None   # too few times
    finally:
        g.log = quiet
    assert model is not None and state["model_score"]["held_back"] == 2
    f = rows[2][2][0][0]
    out = g.learned_edr(model, {250.0: f}, {250.0: g.Crop(np.arange(60.0), np.arange(80.0), f[0])})[250.0].data
    assert out.shape == (60, 80) and 0 < out.min() and out.max() <= g.EDR_MAX


def test_mirror_tile_layout():
    edr = {fl: np.zeros((600, 900), "float32") for fl in g.WAFS_LEVELS}
    edr[340][10, 20] = 0.23
    t = g.mirror_tile(edr, None)
    k = list(g.WAFS_LEVELS).index(340)
    assert t.shape == (600 * 17, 900) and t.dtype == np.uint8          # 8 levels, storm cover, 8 comparison planes
    assert t[k * 600 + 10, 20] == 23 and t[:8 * 600].sum() == 23       # one level, one pixel
    assert (t[8 * 600:9 * 600] == g.MIRROR_NO_DATA).all()              # no storm image
    cb = np.zeros((600, 900), "float32"); cb[5, 5] = 0.6
    assert g.mirror_tile(edr, cb)[8 * 600 + 5, 5] == 60


def synthetic_low_fields(ny=37, nx=72):
    """Made-up GFS fields on a 5 degree grid for low_fields (synthetic, for the test only)."""
    F = {}
    for p in g.GFS_LOW_HPA:
        z = 44330 * (1 - (p / 1013.25) ** 0.1903)
        F[("HGT", p)] = np.full((ny, nx), z); F[("TMP", p)] = np.full((ny, nx), 288.0 - 0.0065 * z)
        F[("UGRD", p)] = np.full((ny, nx), 5.0); F[("VGRD", p)] = np.zeros((ny, nx)); F[("TCDC", p)] = np.zeros((ny, nx))
    for k in ("HGT", "FRICV", "SHTFL", "CAPE", "PRATE", "CPRAT", "CRAIN", "CSNOW", "CFRZR", "CICEP"):
        F[(k, "sfc")] = np.zeros((ny, nx))
    F[("HPBL", "sfc")] = np.full((ny, nx), 1000.0)
    return F


def test_low_levels_estimate():
    F = synthetic_low_fields()
    F[("FRICV", "sfc")][10, 10] = 1.0                                  # a gale over rough ground
    F[("SHTFL", "sfc")][20, 20] = 400.0; F[("HPBL", "sfc")][20, 20] = 2500.0   # a hot afternoon
    F[("HGT", "sfc")][30, 30] = 2500.0                                 # high ground: the low levels are under it
    for p in (850, 800, 700):
        F[("TCDC", p)][5, 5] = 100.0                                   # cloud from about 5,000 to 10,000 ft
    F[("PRATE", "sfc")][5, 5] = 2 / 3600; F[("CRAIN", "sfc")][5, 5] = 1
    F[("PRATE", "sfc")][6, 6] = F[("CPRAT", "sfc")][6, 6] = 8 / 3600; F[("CAPE", "sfc")][6, 6] = 1500
    edr, wx, gnd = g.low_fields(F)
    assert set(edr) == set(g.LOW_LEVELS) and set(wx) == set(g.WX_LEVELS)
    assert edr[10][10, 10] >= 0.14 and edr[10][10, 10] > edr[30][10, 10]         # bumpy near the ground, less higher up
    assert 0.14 <= edr[30][20, 20] < 0.3 and edr[100][20, 20] == 0               # thermals inside the mixed layer only
    assert edr[10][0, 40] == 0 and edr[60][0, 40] == 0                           # light wind, no heat: calm
    assert all(edr[fl][30, 30] == 0 and wx[fl][30, 30] == 0 for fl in (10, 30, 60))   # underground
    assert wx[60][5, 5] >= 1 and wx[10][5, 5] == 0 and wx[100][5, 5] == 2       # cloud, icing where it is below 0 C
    assert gnd[5, 5] == 1 and gnd[6, 6] == 5 and edr[30][6, 6] >= 0.2 and gnd[0, 0] == 0
    # on the official maps' pixels, then into the file after the official levels' storm plane
    E, W, Gd = (lambda e, w, d: ({fl: np.clip(np.rint(g.gfs_on_wafs(v) * 100), 0, 200).astype("uint8") for fl, v in e.items()},
                                 {fl: g.gfs_on_wafs(v) for fl, v in w.items()}, g.gfs_on_wafs(d)))(edr, wx, gnd)
    assert E[10].shape == (600, 900) and E[10].max() >= 20 and Gd.max() == 5
    off = {fl: np.zeros((600, 900), "float32") for fl in g.WAFS_LEVELS}
    t = g.mirror_tile(off, None, None, (E, W, Gd))
    nl, nw = len(g.LOW_LEVELS) + len(g.WAFS_LEVELS), len(g.WX_LEVELS)
    assert t.shape == ((2 * nl + 1 + nw + 1) * 600, 900)
    assert (t[:600] == E[10]).all() and not t[len(g.LOW_LEVELS) * 600:nl * 600].any()   # the estimate first, then the official levels
    assert (t[(nl + 1) * 600:(nl + 1 + len(g.LOW_LEVELS)) * 600] == 1).all()            # the estimate counts as less sure
    assert (t[(2 * nl + 1 + nw) * 600:] == Gd).all()                                     # the ground last


def test_mirror_file_round_trip():
    """The page reads the file as: gunzip, then fill in the runs (decode_runs does the same)."""
    import gzip, tempfile
    from datetime import datetime, timezone
    edr = {fl: np.zeros((600, 900), "float32") for fl in g.WAFS_LEVELS}
    edr[340][10, 20:30] = 0.23; edr[390][300, 0] = 0.45; edr[140][599, 899] = 0.15
    want = g.mirror_tile(edr, None)
    with tempfile.TemporaryDirectory() as d:
        name = g.save_mirror_tile(d, datetime(2026, 12, 11, 3, tzinfo=timezone.utc), datetime(2026, 12, 10, 18, tzinfo=timezone.utc), edr, None)
        assert name == "2026121103_2026121018.gz"
        body = gzip.decompress(open(os.path.join(d, name), "rb").read())
    assert (g.decode_runs(body, want.size).reshape(want.shape) == want).all()
    assert want.shape == (17 * 600, 900) and not want[9 * 600:].any()   # no previous run: the comparison planes are empty
    # the previous run, compared: only where nothing as rough is within 2 pixels in the other run
    prev = {fl: v.copy() for fl, v in edr.items()}
    prev[340][10, 20:25] = 0.23; prev[340][10, 25:30] = 0.15; prev[300][50, 50] = 0.47
    t = g.mirror_tile(edr, np.full((600, 900), 0.3, "float32"), prev)
    j340, j300 = list(g.WAFS_LEVELS).index(340), list(g.WAFS_LEVELS).index(300)
    p340, p300 = t[(9 + j340) * 600:(10 + j340) * 600], t[(9 + j300) * 600:(10 + j300) * 600]
    assert (p340[10, 20:27] == 0).all() and (p340[10, 27:30] == 2).all() and p340.sum() == 6   # moderate now, light before
    assert p300[50, 50] == 4 and p300.sum() == 4                                                # severe before, nothing now
    moved = {fl: np.roll(v, 2, axis=1) for fl, v in edr.items()}                               # moved two pixels: no difference
    assert not g.mirror_tile(edr, None, moved)[9 * 600:].any()
    a = np.zeros((5, 7), "uint8"); a[2, 3] = 3
    assert (g.grow(a, 1) == np.pad(np.full((3, 3), 3, "uint8"), ((1, 1), (2, 2)))).all()
    with tempfile.TemporaryDirectory() as d:
        name = g.save_mirror_tile(d, datetime(2026, 12, 11, 3, tzinfo=timezone.utc), datetime(2026, 12, 10, 18, tzinfo=timezone.utc), edr,
                                  np.zeros((600, 900), "float32"), prev)
        assert name == "2026121103_2026121018sc.gz"   # storm image and comparison in: a new name
    x = np.array([0, 0, 5, 5, 5, 0, 200, 0, 0, 0, 255, 255] + [0] * 300 + [7], np.uint8)   # gaps over 127 take two bytes
    assert (g.decode_runs(g.encode_runs(x), x.size) == x).all()


TOOLS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tools")


def test_kept_routes():
    """What a followed flight's file keeps, from the site's own files of every flight: its paths for longer than a week, its times
    and aircraft, others on the route; and nothing from sources used before."""
    sys.path.insert(0, TOOLS)
    import all_routes as ar, tracks as tr
    assert tr.unline(ar.polyline([(5147, -46), (4064, -7378), (-3, 18000)])) == [[5147, -46], [4064, -7378], [-3, 18000]]
    assert abs(tr.km([51.47, -0.45], [40.64, -73.78]) - 5540) < 15
    day, t0 = 86400, 1893456000
    row = lambda t, ac="B77W X-TEST", path=True, off=0: [t, abs(t) + 28800, ac, ar.polyline([(5147, -46), (5400 + off, -4000), (4064, -7378)]) if path else "", ar.polyline([(0, 2), (500, 37), (1000, 2)]) if path else ""]
    d = {**tr.blank({"flight": "ZZ1", "from": "LHR", "to": "JFK"}), "source": "OpenSky Network; adsb.lol archive", "seen": [1], "callsign": "ZZZ1", "flown": [[5, 6]], "planes": [[5000, "A359 X-OLD"]], "levels": [[0, 350]],
         "tracks": [{"day": None, "hand": True, "pts": [[5, 5]]}, {"day": 1000 * (t0 - 20 * day), "src": "adsb.lol", "pts": [[1, 1]], "avoid": {"a": 1}}, {"day": 1000 * (t0 + 100), "src": "adsb.lol", "pts": [[2, 2]], "avoid": {"b": 1}},
                    {"day": 1000 * t0, "pts": [[3, 3]]}, {"day": 1000 * (t0 - 9 * day), "src": "adsb.lol", "other": True, "pts": [[4, 4]]}]}
    ways = {"ZZ1": [row(t0), row(-(t0 - day), "B77W X-TWO"), row(t0 - 2 * day, "", False)], "ZZ2": [row(t0 + 50), row(t0 - 60)], "": [row(t0 + 70, off=1), row(t0 + 80, off=2)]}
    tr.update(d, ways)
    kinds = [(bool(t.get("hand")), bool(t.get("other")), t["day"] and t["day"] // 1000 - t0) for t in d["tracks"]]
    assert kinds == [(True, False, None), (False, False, 0), (False, False, -day), (False, False, -20 * day), (False, True, 80), (False, True, 70), (False, True, 50), (False, True, -9 * day)], kinds
    assert d["tracks"][1]["pts"] == [[51.47, -0.46], [54.0, -40.0], [40.64, -73.78]] and d["tracks"][1]["prof"] == [[0.0, 20], [0.5, 370], [1.0, 20]]
    assert d["tracks"][1]["avoid"] == {"b": 1} and "avoid" not in d["tracks"][2] and d["tracks"][3]["avoid"] == {"a": 1}      # a score stays with its flight
    assert d["flown"] == [[t0, t0 + 28800], [t0 - 2 * day, t0 - 2 * day + 28800]]              # only takeoffs that were heard
    assert d["planes"] == [[1000 * t0, "B77W X-TEST"], [1000 * (t0 - day), "B77W X-TWO"]] and not d["pair"] and "seen" not in d and "callsign" not in d
    same = json.dumps(d)
    tr.update(d, ways)
    assert json.dumps(d) == same                             # nothing new, nothing changed
    tr.update(d, {"ZZ1": [row(t0 + k * day) for k in range(9, 0, -1)]})
    assert [t["day"] // 1000 - t0 for t in d["tracks"] if not t.get("other") and not t.get("hand")] == [k * day for k in range(9, 2, -1)] and len(d["flown"]) == tr.TIMES
    e = tr.blank({"flight": "ZZ9", "from": "LHR", "to": "JFK"})
    tr.update(e, ways)
    assert e["pair"] and e["flown"] == [] and "planes" not in e and len(e["tracks"]) == tr.OTHERS     # only others fly it: never their times or aircraft
    asked, real = [], tr.http
    try:
        tr.http = lambda url: (asked.append(url), (500, ""))[1]
        was = json.dumps(e)
        tr.fetch({"ZZ9": e, "ZZ1": d}, "https://x")
        assert json.dumps(e) == was and asked == [f"https://x/data/ways/{tr.bucket('LHRJFK')}.json"] * 1     # the site doesn't answer: all stays
    finally:
        tr.http = real


def test_opensky_only_where_needed():
    """OpenSky is asked only about flights without a good path of their own, not again the same day, and what it gave goes when it is
    switched off."""
    sys.path.insert(0, TOOLS)
    import opensky as sky, tracks as tr
    now, asked = 1893456000, []
    at = {"LHR": (51.47, -0.46, "EGLL"), "JFK": (40.64, -73.78, "KJFK")}
    good = {"day": 1000 * now, "src": "adsb.lol", "pts": [[51.47 - .18 * k, -.46 - 1.22 * k] for k in range(61)]}
    seen = {"icao24": "abc123", "callsign": "TST7 ", "firstSeen": now - 40000, "lastSeen": now - 12000, "estArrivalAirport": "KJFK"}

    def http(url, data=None, headers=None, timeout=40):
        asked.append(url)
        if "token" in url:
            return 200, '{"access_token": "x"}'
        if url.endswith("index.json"):
            return 200, '{"codes": {"TST": "ZZ"}}'
        if "/tracks/" in url:
            return 200, json.dumps({"path": [[0, a, b, 9000, 0, False] for a, b in good["pts"]]})
        return 200, json.dumps([seen, {**seen, "callsign": "XXX1"}] if int(url.split("begin=")[1].split("&")[0]) <= seen["firstSeen"] <= int(url.split("end=")[1]) else [])
    real, read = tr.http, sky.read_archive
    try:
        tr.http, sky.read_archive = http, lambda *a: {}
        files = {n: tr.blank({"flight": n, "from": "LHR", "to": "JFK"}) for n in ("ZZ7", "ZZ8", "ZZ9")}
        files["ZZ9"]["tracks"] = [good]
        s = sky.OpenSky(http, ("id", "secret"))
        tr.fetch_sky(files, at, "https://x", now=now, sky=s)
        assert [(t["src"], t.get("other")) for t in files["ZZ7"]["tracks"]] == [("OpenSky", None)] and files["ZZ7"]["flown"] == [[now - 40000, now - 12000]]
        assert files["ZZ8"]["tracks"][0]["other"] and files["ZZ8"]["flown"] == []          # not seen itself: others on the pair, never their times
        assert files["ZZ9"]["tracks"] == [good] and "sky" not in files["ZZ9"]
        assert sum("departure" in u for u in asked) == sky.DAYS                            # one airport, asked once
        n = len(asked)
        tr.fetch_sky(files, at, "https://x", now=now + 3600, sky=s)
        assert len(asked) == n
        sky.read_archive = lambda day, *a: {"abc123": [[seen["firstSeen"] + 400 * k, a, b, 35000] for k, (a, b) in enumerate(good["pts"])]}
        d = tr.blank({"flight": "ZZ7", "from": "LHR", "to": "JFK"})
        tr.fetch_sky({"ZZ7": d}, at, "https://x", True, now, s)
        assert d["tracks"][0]["prof"] and len(d["tracks"][0]["pts"]) > 50                  # the archive's path, with its levels
        sky.ON = False
        tr.fetch_sky(files, at, "https://x", now=now + 90000)
        assert not files["ZZ7"]["tracks"] and "sky" not in files["ZZ7"] and files["ZZ9"]["tracks"] == [good]
    finally:
        tr.http, sky.read_archive, sky.ON = real, read, True


def test_followed_flights_list():
    """A looked-up flight goes on the list once, flights without "auto" stay, and only the newest looked-up ones are kept."""
    sys.path.insert(0, TOOLS)
    import tracks as tr
    codes = {"LHR", "JFK", "SIN", "BKK"}
    L = [{"flight": "ZY1", "from": "SIN", "to": "BKK"}]
    q = lambda f, a, b: {"flight": f, "from": a, "to": b}
    assert tr.add(L, q("zz 235", "lhr", "JFK"), codes) == ("added", [])
    assert L[-1] == {"flight": "ZZ235", "from": "LHR", "to": "JFK", "auto": True}
    assert tr.add(L, q("ZZ235", "LHR", "JFK"), codes)[0] == "listed" and tr.add(L, q("ZZ235", "LHR", "SIN"), codes)[0] == "route"
    for bad in [("X", "LHR", "JFK"), ("ZZ235", "LHR", "XXX"), ("ZZ235", "LHR", "LHR"), ("ZZ2;rm", "LHR", "JFK")]:
        assert tr.add(L, q(*bad), codes)[0] == "bad"
    tr.add(L, q("ZX1", "LHR", "JFK"), codes)
    assert len(L) == 3
    for i in range(tr.AUTO_KEEP):
        what, gone = tr.add(L, q(f"ZQ{i}", "BKK", "SIN"), codes)
    assert len(L) == 1 + tr.AUTO_KEEP and L[0]["flight"] == "ZY1" and L[-1]["flight"] == f"ZQ{tr.AUTO_KEEP - 1}" and gone[0]["flight"] == "ZX1"
    d = tr.blank(L[0])
    tr.by_hand(d, {"via": [[1, 2.004], [3, 4]], "levels": [[0, 320]], "flown": [100, 200]})
    assert d["levels"] == [[0.0, 320]] and d["tracks"] == [{"day": 100000, "hand": True, "pts": [[1.0, 2.0], [3.0, 4.0]], "end": 200}]
    tr.HIDE.clear(); tr.hide(L[:1])
    import io, contextlib
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        tr.log("  ZY1: 3 paths")
    tr.HIDE.clear()
    assert out.getvalue() == "  flight 1: 3 paths\n"                      # the public log never names a flight


def test_sealed_state():
    """Flights and routes are kept on one-commit branch "state", opened only by the flight number or the secret."""
    import shutil, subprocess, tempfile
    sys.path.insert(0, TOOLS)
    try:
        import cryptography  # noqa: F401
    except ImportError:
        print("  skipped: no cryptography")
        return
    import vault as va
    assert va.derive("TST123")[0] == "a23e5174cd6ffd1960e9a70d"                  # the page makes the same name (trackKey in app.js)
    with tempfile.TemporaryDirectory() as d:
        repo, work = os.path.join(d, "r.git"), os.path.join(d, "w")
        subprocess.run(["git", "init", "-q", "--bare", repo], check=True)
        subprocess.run(["git", "clone", "-q", repo, work], check=True, stderr=subprocess.DEVNULL)
        assert va.pull(work) == (None, {})
        v = va.Vault("secret")
        v.flights += [{"flight": "TST123", "from": "LHR", "to": "JFK"}, {"flight": "TST9", "from": "LHR", "to": "JFK"}]
        v.put("TST123", {"tracks": [1]}); v.put("TST9", {"tracks": [2]}); v.save_list()
        assert va.push(v.files, None, work)
        sha, files = va.pull(work)
        blob = b"".join(files.values()) + " ".join(files).encode()
        assert len(files) == 4 and not any(x in blob for x in (b"TST", b"LHR", b"JFK"))
        w = va.Vault("secret", files)
        assert [f["flight"] for f in w.flights] == ["TST123", "TST9"] and w.get("TST123") == {"tracks": [1]} and w.get("LHR-JFK") == {"flight": "TST123"}
        assert w.get("TST7") is None and va.Vault("other", files).lost and not w.lost
        n = va.Vault("new", files, "secret")                     # a new key: the old one opens the list, and saving seals it with the new
        n.save_list()
        assert n.old and not n.lost and n.flights == w.flights and va.Vault("new", n.files).flights == w.flights and va.Vault("secret", n.files).lost
        assert va.Vault("new", files, "wrong").lost and not va.Vault("secret", files, "new").old
        same = dict(w.files); w.put("TST9", {"tracks": [2]})
        assert w.files == same                                   # unchanged routes aren't sealed again
        w.drop(w.flights.pop(0)); w.save_list()
        assert w.get("TST123") is None and w.get("LHR-JFK") == {"flight": "TST9"}
        assert not va.push(w.files, "0" * 40, work) and va.push(w.files, sha, work)   # not over someone else's save
        log = subprocess.run(["git", "-C", repo, "rev-list", "--count", "state"], capture_output=True, text=True).stdout
        assert log.strip() == "1"                                # no history: one commit, replaced each time
        shutil.rmtree(work)


def test_track_run_from_start_to_end():
    """tools/tracks.py as the workflow runs it, against a made-up site: the saved routes are looked at, a flight is added with its
    routes, the list gets its new key and is never saved over when no key opens it, and neither the log nor the branch names a flight."""
    import contextlib, io, subprocess, tempfile, time
    sys.path.insert(0, TOOLS)
    try:
        import cryptography  # noqa: F401
    except ImportError:
        print("  skipped: no cryptography")
        return
    import all_routes as ar, avoid, tracks as tr, vault as va
    now = int(time.time())
    saved = {**tr.blank({"flight": "ZY77", "from": "SIN", "to": "BKK"}), "fetched": now, "levels": [[0, 350]], "tracks": [{"day": None, "hand": True, "pts": [[5, 102], [10, 101]]}]}
    row = [now - 90000, now - 60000, "B77W X-TEST", ar.polyline([(5100 + k * 10, -k * 200) for k in range(30)]), ar.polyline([(0, 2), (1000, 2)])]
    real, cwd, env = (tr.http, avoid.add_avoid), os.getcwd(), dict(os.environ)
    tr.http = lambda url, **k: (200, json.dumps({"LHRJFK": {"ZZ235": [row]}})) if url == f"https://x/data/ways/{tr.bucket('LHRJFK')}.json" else (404, "")
    avoid.add_avoid = lambda *a, **k: None
    with tempfile.TemporaryDirectory() as d:
        repo, work, event = os.path.join(d, "r.git"), os.path.join(d, "w"), os.path.join(d, "event.json")
        subprocess.run(["git", "init", "-q", "--bare", repo], check=True)
        subprocess.run(["git", "clone", "-q", repo, work], check=True, stderr=subprocess.DEVNULL)
        os.environ.update(OLD_FLIGHTS_KEY="k", WTD_SITE="https://x", GITHUB_EVENT_PATH=event, GITHUB_OUTPUT=os.path.join(d, "out"))
        os.environ.pop("GITHUB_ACTIONS", None); os.environ.pop("FLIGHTS_KEY", None)
        os.chdir(work)
        try:
            def go(ev, key="k"):
                tr.HIDE.clear()
                open(os.environ["GITHUB_OUTPUT"], "w").close()
                json.dump(ev, open(event, "w"))
                out = io.StringIO()
                with contextlib.redirect_stdout(out):
                    assert tr.main() == 0
                text, files = out.getvalue(), va.pull(work)[1]
                public = text.encode() + b"".join(files.values()) + " ".join(files).encode()
                assert not any(w in public for w in (b"ZY77", b"ZZ235", b"LHR", b"SIN", b"BKK", b"JFK", b"X-TEST")), text
                return open(os.environ["GITHUB_OUTPUT"]).read(), va.Vault(key, files), text
            changed, v, text = go({"schedule": "x"})                   # the first run ever: an empty list
            assert v.flights == [] and "No FLIGHTS_KEY" in text
            v.flights.append({"flight": "ZY77", "from": "SIN", "to": "BKK", "callsign": "ZYY77"})
            v.put("ZY77", saved)
            v.save_list()
            assert va.push(v.files, va.pull(work)[0], work)
            changed, v, _ = go({"schedule": "x"})                      # nothing new for it
            assert changed == "changed=false\n" and v.flights == [{"flight": "ZY77", "from": "SIN", "to": "BKK"}] and v.get("SIN-BKK") == {"flight": "ZY77"}
            assert v.get("ZY77")["tracks"][0]["hand"] and v.get("ZY77")["levels"] == [[0, 350]]
            changed, v, _ = go({"inputs": {"flight": "zz235", "from": "LHR", "to": "JFK"}})
            f = v.get("ZZ235")
            assert changed == "changed=true\n" and len(v.flights) == 2 and len(f["tracks"]) == 1 and f["fetched"] >= now and f["planes"][0][1] == "B77W X-TEST" and f["flown"] == [row[:2]]
            os.environ["FLIGHTS_KEY"] = "new"
            changed, v, text = go({"schedule": "x"}, "new")            # nothing new: the site isn't deployed again; the list has its new key
            assert changed == "changed=false\n" and len(v.flights) == 2 and "new key" in text and va.Vault("k", v.files).lost
            del os.environ["OLD_FLIGHTS_KEY"]
            assert len(go({"schedule": "x"}, "new")[1].flights) == 2   # and the old one can go
            os.environ["FLIGHTS_KEY"] = "wrong"
            sha = va.pull(work)[0]
            try:
                go({"schedule": "x"})
                raise AssertionError("saved over a list it couldn't open")
            except SystemExit as e:
                assert "Nothing was touched" in str(e) and va.pull(work)[0] == sha
            os.environ["FLIGHTS_KEY"] = "new"
            for bad in ({"flight": "ZZ235", "from": "LHR", "to": "SIN"}, {"flight": "rm -rf", "from": "LHR", "to": "JFK"}):
                try:
                    go({"client_payload": bad})
                    raise AssertionError("took " + str(bad))
                except SystemExit as e:
                    assert "ZZ235" not in str(e) and "LHR" not in str(e)
        finally:
            os.chdir(cwd); os.environ.clear(); os.environ.update(env); tr.HIDE.clear()
            tr.http, avoid.add_avoid = real


def test_only_permitted_sources():
    """No code asks the sources WTD may not use (THIRD_PARTY.md says why). OpenSky, back "for now", stays behind its one switch."""
    root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
    hosts = ("https://opensky-network.org/api", "auth.opensky-network.org", "adsbdb.com", "adsb.fi", "airplanes.live", "tar1090-db", "Mictronics/")
    for folder in ("tools", "site", ".github/workflows", "."):
        for name in sorted(os.listdir(os.path.join(root, folder))):
            if name.endswith((".py", ".js", ".html", ".yml")):
                text = open(os.path.join(root, folder, name), encoding="utf-8").read()
                assert not [h for h in hosts if h in text and not (name == "opensky.py" and "opensky" in h)], (folder, name)


def test_avoidance_score():
    """A path that swings round a made-up rough patch scores better than the straight line."""
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tools"))
    import avoid as av
    rough = lambda lat, lon, fl, t: 0.25 if abs(lat) < 2 and 9 < lon < 21 and fl >= 330 else 0.0
    files = {"XX1": {"from": "AAA", "to": "BBB", "levels": [[0, 350]],
                     "tracks": [{"day": 1000 * 1796700000, "hand": True, "end": 1796700000 + 4 * 3600, "pts": [[5, 10], [5, 20]]},
                                {"day": 1000 * 1796600000, "pts": [[0, 15]]},                 # too little seen: not scored
                                {"day": 1000 * 1790000000, "hand": True, "pts": [[5, 15]]}]}}  # too old
    av.add_avoid(files, {"AAA": (0, 0), "BBB": (0, 30)}, 1796700000 + 86400, log=lambda *a: None, forecast=lambda t0, t1: (rough, "2026-12-08T06Z"))
    a = files["XX1"]["tracks"][0]["avoid"]
    assert a["flown"]["moderate"] == 0 and a["direct"]["moderate"] > 60 and a["extra_km"] > 50 and a["off_km"] > 500 and a["run"] == "2026-12-08T06Z"
    assert "avoid" not in files["XX1"]["tracks"][1] and "avoid" not in files["XX1"]["tracks"][2]
    low = av.compare(*[av.resample([[0, 0], [0, 30]])[0]] * 2, [[0, 300]], 0, 14400, rough)   # below the patch
    assert low["flown"]["light"] == 0


def test_wind_tile_and_sigmets():
    import numpy as np
    u, v = np.zeros((721, 1440)), np.zeros((721, 1440))
    u[0, 0], v[4, 8], u[720, 1436] = 51.44, -25.72, 400.0              # m/s: 100 kt east, 50 kt south, off the scale
    tile = g.wind_tile({h: (u, v) for h in g.WIND_MIRROR_HPA.values()})
    assert tile.shape == (181 * 3, 360, 3) and tuple(tile[0, 0]) == (178, 128, 0) and tile[1, 2, 1] == 103
    assert tile[180, 359, 0] == 255 and tile[181 + 1, 2, 1] == 103                         # clipped; every level present
    assert abs(float(g.pressure_fl(25000)) - 340) < 3 and abs(float(g.pressure_fl(15000)) - 446) < 4 and abs(float(g.pressure_fl(101325))) < 1
    top = np.full((721, 1440), np.nan); top[2, 5] = 20000.0               # one storm top inside the first 1 degree box
    sky = g.wind_tile({**{h: (u, v) for h in g.WIND_MIRROR_HPA.values()}, "sky": (np.full((721, 1440), 11000.0), top)})
    assert sky.shape == (181 * 4, 360, 3) and sky[543, 0, 0] == 120 and sky[543, 1, 1] == 129 and sky[543, 0, 1] == 0 and sky[544, 1, 1] == 0
    lv, full = list(g.WIND_MIRROR_HPA.values()), lambda v: np.full((721, 1440), float(v))
    air = g.wind_tile({**{h: (u, v) for h in lv}, "sky": (full(11000), top), "air": ({h: full(273.15 - 40 - 10 * i) for i, h in enumerate(lv)}, {h: full(33 * i) for i, h in enumerate(lv)}, full(96))})
    assert air.shape == (181 * 7, 360, 3) and tuple(air[181 * 4, 0]) == (60, 0, 100) and tuple(air[181 * 6, 5]) == (40, 60, 0)
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tools"))
    import sigmets as sg
    ring = [{"lat": 1, "lon": 2}, {"lat": 3, "lon": 4}, {"lat": 5, "lon": 6}]
    rows = [{"hazard": "TS", "qualifier": "EMBD", "validTimeFrom": 50, "validTimeTo": 200, "top": 45000, "coords": ring},
            {"hazard": "TURB", "validTimeTo": 90, "coords": ring},                          # over
            {"hazard": "VA", "validTimeTo": 300, "coords": [ring, ring[:2]]},               # two areas, one too small
            {"hazard": "ICE", "validTimeTo": 300, "coords": []}]
    out = sg.slim(rows, 100)
    assert [(s["hazard"], len(s["pts"])) for s in out] == [("TS", 3), ("VA", 3)] and out[0]["pts"][0] == [1, 2] and out[0]["top"] == 45000


def test_airport_weather_list():
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tools"))
    import airport_wx as aw
    page = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "site", "app.js"), encoding="utf-8").read()
    codes = aw.wanted(page)
    assert {"LHR", "ATL", "SIN"} <= set(codes) and len(codes) > 80 and len(codes) == len(set(codes))
    aw.MISSED.update({("metar", "XAAA")})                # one request failed: the published report stays, the rest is new
    os.environ["WTD_SITE"], real = "https://example.invalid", aw.g.http_get
    aw.g.http_get = lambda *a, **k: json.dumps({"airports": {"AAA": {"obs": {"rawOb": "old"}, "taf": {"raw": "old"}}}}).encode()
    try:
        out = {"AAA": {"taf": {"raw": "new"}}}
        aw.keep_old(out, {"AAA": "XAAA"}, ["AAA"], "airports.json")
    finally:
        aw.g.http_get = real; os.environ.pop("WTD_SITE"); aw.MISSED.clear()
    assert out == {"AAA": {"taf": {"raw": "new"}, "obs": {"rawOb": "old"}}}
    t = aw.slim_taf({"issueTime": "x", "validTimeFrom": 1, "validTimeTo": 2, "rawTAF": "TAF", "fcsts": [
        {"timeFrom": 1, "timeTo": 2, "wdir": 160, "wspd": 8, "wgst": None, "clouds": [{"cover": "SCT", "base": 1800, "type": None}]}]})
    assert t["fcsts"] == [{"timeFrom": 1, "timeTo": 2, "wdir": 160, "wspd": 8, "clouds": [["SCT", 1800]]}]


def test_site_files_are_whole():
    site = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "site")
    sw = open(os.path.join(site, "sw.js"), encoding="utf-8").read()
    for needle in ('addEventListener("install"', 'addEventListener("fetch"', "caches.match", "./index.html"):
        assert needle in sw, "sw.js has lost " + needle             # without it the page can't open offline
    page = open(os.path.join(site, "index.html"), encoding="utf-8").read()
    app = open(os.path.join(site, "app.js"), encoding="utf-8").read()
    assert page.rstrip().endswith("</html>") and 'serviceWorker.register("sw.js")' in app and app.rstrip().endswith("}")
    import re, shutil, tempfile
    sys.path.insert(0, TOOLS)
    from stamp import stamp
    with tempfile.TemporaryDirectory() as d:                      # published, the page and its code get one version, made from their content
        a, b = os.path.join(d, "a"), os.path.join(d, "b")
        shutil.copytree(site, a); shutil.copytree(site, b)
        with open(os.path.join(b, "app.js"), "a") as f:
            f.write("\n")
        va, vb = stamp(a, "2030-01-15T00:00:00Z"), stamp(b, "2030-01-15T00:00:00Z")
        text = lambda n: open(os.path.join(a, n), encoding="utf-8").read()
        assert va != vb and f'const V = "{va}"' in text("sw.js") and f'src="app.js?v={va}"' in text("index.html") and "2030-01-15T00:00:00Z" in text("app.js")
        for typed, home in (("", ""), ("https://example.com/", "https://example.com"), ("example.com", "https://example.com"), ('x"; y', "")):   # the site's own address
            c = os.path.join(d, "c"); shutil.copytree(site, c); os.environ["WTD_HOME"] = typed
            try:
                vc = stamp(c, "2030-01-15T00:00:00Z")
            finally:
                del os.environ["WTD_HOME"]
            assert f'const HOME = "{home}", OLD' in open(os.path.join(c, "app.js"), encoding="utf-8").read() and (vc == va) == (not home)
            shutil.rmtree(c)


def test_coastline_tiles():
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tools"))
    import geo
    # an L-shaped island, clockwise, from 5 to 25 east and 5 to 25 north: cut into 10 degree tiles
    ring = [(5, 5), (5, 25), (15, 25), (15, 15), (25, 15), (25, 5)]
    assert geo.ring_area(ring) < 0
    tiles = geo.cut_tiles([[ring]], 10)
    # the tile at 20-30 E, 20-30 N is sea; the others hold the pieces, and the pieces add up to the whole
    assert sorted(tiles) == [(c, r) for c in (18, 19, 20) for r in (9, 10, 11) if (c, r) not in ((20, 11),)]
    total = sum(abs(geo.ring_area(p[0])) for tp in tiles.values() for p in tp)
    assert abs(total - abs(geo.ring_area(ring))) < 1e-9
    assert all(geo.ring_area(p[0]) < 0 for tp in tiles.values() for p in tp), "still clockwise"
    # the cut edges get a point every degree, so two tiles draw their shared edge the same on the globe
    piece = tiles[(18, 9)][0][0]
    dense = geo.densify(piece, (0, 10, 0, 10))
    on_edge = sorted(p[1] for p in dense if p[0] == 10)
    assert on_edge == [float(k) for k in range(5, 11)], on_edge
    packed = geo.pack_ring(dense, 100)
    assert packed[:2] == [round(dense[0][0] * 100), round(dense[0][1] * 100)] and len(packed) % 2 == 0
    # a whole build from a stand-in file, with the uncut file for the globe
    tmp = tempfile.mkdtemp()
    src = os.path.join(tmp, "src"); os.makedirs(src)
    gj = {"type": "FeatureCollection", "features": [{"type": "Feature", "properties": {},
          "geometry": {"type": "Polygon", "coordinates": [[list(p) for p in ring + [ring[0]]]]}}]}
    for n in ("ne_50m_land", "ne_10m_land"):
        json.dump(gj, open(os.path.join(src, n + ".geojson"), "w"))
    old = os.environ.get("NE_DIR"); os.environ["NE_DIR"] = src
    try:
        geo.build_land(os.path.join(tmp, "land"))
    finally:
        os.environ.pop("NE_DIR") if old is None else os.environ.__setitem__("NE_DIR", old)
    ix = json.load(open(os.path.join(tmp, "land", "index.json")))
    assert [L["lv"] for L in ix["levels"]] == [1, 2, 3] and ix["world"] == "world1.json" and len(ix["id"]) == 10
    assert ix["levels"][1]["t"] == ["0_0", "0_10", "0_20", "10_0", "10_10", "10_20", "20_0", "20_10"], ix["levels"][1]["t"]
    w = json.load(open(os.path.join(tmp, "land", "world1.json")))
    assert len(w["p"]) == 1 and len(w["p"][0][0]) == 12, "uncut: one ring of six corners"


def test_regions_evened_out():
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tools"))
    import geo
    units = {("few", i): ("AAA", None, 5000) for i in range(6)}                                  # an ordinary country: as it is
    units |= {("many", i): ("BBB", None if i == 7 else "north" if i < 15 else "south", 1000) for i in range(30)}    # many small ones: their regions
    units |= {("tiny", i): ("CCC", None, 100) for i in range(12)}                                 # tiny ones without regions: none
    group = geo.units_to_draw(units, lambda i: [(("many", 20), 1), (("many", 3), 2)])
    assert {group["few", i] for i in range(6)} == {("few", i) for i in range(6)}
    assert {group["many", i] for i in range(30)} == {"north", "south"} and group["many", 7] == "north", "the one without a region joins the neighbour it touches most"
    assert not any(k[0] == "tiny" for k in group)
    # loose edges become whole lines, broken only where three meet, and a closed ring stays closed
    lines = list(geo.chains([((0, 0), (1, 0)), ((2, 0), (1, 0)), ((2, 0), (3, 0)), ((2, 0), (2, 1)), ((9, 9), (9, 8)), ((9, 8), (8, 8)), ((8, 8), (9, 9))]))
    assert sorted(len(q) for q in lines) == [2, 2, 3, 4] and sum(q[0] == q[-1] for q in lines) == 1, lines


def test_parsers():
    assert g.parse_place("hkg")["tz"] == "Asia/Hong_Kong"
    assert g.parse_duration("9h") == 540
    assert g.parse_duration("9h05") == 545
    assert g.parse_duration("9:05") == 545
    assert g.parse_duration("545m") == 545
    t = g.parse_time("2026-12-12T22:20+11:00")
    assert t == datetime(2026, 12, 12, 11, 20, tzinfo=timezone.utc)
    assert g.parse_place("syd")["code"] == "SYD"
    assert g.parse_place("1.5,103.9")["lat"] == 1.5


def test_terrain_tiles():
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tools"))
    import gzip
    import terrain as tr

    def decode(b, n, q):                      # as terrDecode in site/app.js
        b = gzip.decompress(b); m = n + 2; N = m * m
        z = (np.frombuffer(b[:N], np.uint8).astype(np.int32) << 8) | np.frombuffer(b[N:2 * N], np.uint8)
        d = np.where(z & 1, -((z + 1) >> 1), z >> 1).reshape(m, m)
        return np.cumsum(d, axis=1) * q
    h = np.array([[0, 5, 3000, 8848], [-20, 12, 11, 0], [1, 2, 3, 4], [400, 300, 200, 100]], np.float32)
    back = decode(tr.encode(h, 5), 2, 5)
    assert np.abs(back - np.maximum(h, 0)).max() <= 2.5, "within half a step; sea is 0"
    # a tiny build over 10 x 10 degrees with made-up source tiles: a cone of land near 115E 25N (synthetic)
    real = tr.fetch
    def fake(z, x, y):
        W = 256 * 2 ** z
        yy, xx = np.mgrid[0:256, 0:256]
        lon = (x * 256 + xx + 0.5) / W * 360 - 180
        lat = np.degrees(np.arctan(np.sinh(math.pi * (1 - 2 * (y * 256 + yy + 0.5) / W))))
        return (3000 - 1000 * np.hypot(lon - 115, lat - 25)).astype(np.float32)
    tr.fetch = fake
    try:
        with tempfile.TemporaryDirectory() as d:
            note = tr.build(d, (110, 120, 20, 30))
            ix = json.load(open(os.path.join(d, "index.json")))
            L1, L2 = ix["levels"]
            assert (L1["lv"], L1["d"], L1["n"]) == (1, 90, 450) and L1["t"] == ["90_0"], L1["t"]
            assert (L2["lv"], L2["d"], L2["n"]) == (2, 10, 400) and L2["t"] == ["110_20"], L2["t"]
            g2 = decode(open(os.path.join(d, "2", "110_20.bin"), "rb").read(), 400, L2["q"])
            r, c = 1 + 200, 1 + 200                # 115E 25N is the middle of the tile
            assert abs(g2[r, c] - 3000) < 40 and g2[1, 1] == 0, (g2[r, c], g2[1, 1])
            g1 = decode(open(os.path.join(d, "1", "90_0.bin"), "rb").read(), 450, L1["q"])
            # 115E 25N in the 90E 0N tile: column 125, row 65 * 5 from the top, plus the border
            assert 2000 < g1[1 + (90 - 25) * 5, 1 + 25 * 5] < 3100
            assert "level 2" in note
    finally:
        tr.fetch = real


def test_flight_number_with_several_routes():
    """The page follows the route the site keeps flown paths for, not the public list's (tests/route_pick.mjs)."""
    import shutil
    import subprocess
    if not shutil.which("node"):
        print("  skipped: no node")
        return
    here = os.path.dirname(os.path.abspath(__file__))
    r = subprocess.run(["node", os.path.join(here, "route_pick.mjs")], capture_output=True, text=True)
    assert r.returncode == 0 and "FAIL" not in r.stdout, r.stdout + r.stderr


def test_best_heard_path_is_kept():
    """A long flight heard well one day and hardly on the next keeps the good path (tools/all_routes.py)."""
    sys.path.insert(0, TOOLS)
    import all_routes as ar
    now, day = 1893456000 + 8 * 86400, 86400
    whole, half, hardly = (ar.polyline([(0, i * 200) for i in range(n)] + [(0, 3800)]) for n in (19, 10, 2))
    row = lambda ago, path: ("LHRJFK", "ZZ123", [int(now - ago * day), 0, "", path, "??", int(now - ago * day)])
    kept = lambda ways, no="ZZ123": {round((now - r[5]) / day): r[3] for r in ways["LHRJFK"][no] if r[3]}
    ways = ar.merge({}, [row(k, p) for k, p in ((1, hardly), (2, hardly), (3, hardly), (4, half), (5, hardly), (6, whole), (7, whole))], now)
    assert kept(ways) == {1: hardly, 2: hardly, 3: hardly, 4: half, 6: whole} and len(ways["LHRJFK"]["ZZ123"]) == 7, kept(ways)
    now += 3 * day                                           # the best is too old by now: the next best is still there
    assert set(kept(ar.merge(ways, [], now)).values()) == {hardly, half}
    now -= 3 * day
    ways = ar.merge({}, [row(k, whole) for k in range(1, 7)], now)
    assert sorted(kept(ways)) == [1, 2, 3]                   # all heard: the newest alone
    ways = ar.merge({}, [("LHRJFK", "", row(k / 10, whole if k == 9 else hardly)[2]) for k in range(1, 10)], now)
    assert [r[3] for r in ways["LHRJFK"][""]] == [hardly] * 4 + [whole]      # numbers not known: the same
    # flown once a month: the last path that can be followed stays, for want of a newer one, but not for ever
    ways = ar.merge({}, [row(20, whole), row(25, whole), row(15, hardly)], now)
    assert kept(ways) == {20: whole}, kept(ways)
    assert kept(ar.merge(ways, [row(1, hardly)], now)) == {20: whole, 1: hardly}
    ways = ar.merge(ways, [row(1, whole)], now)
    assert kept(ways) == {1: whole}
    assert kept(ar.merge(ways, [], now + 30 * day)) == {1 + 30 - 30: whole}
    assert not ar.merge(ways, [], now + ar.LAST * day)


def test_coverage_counts_passengers():
    """tools/coverage.py: who gets both airports and a real route, by seats, freight left out."""
    sys.path.insert(0, TOOLS)
    import all_routes as ar
    import coverage as co
    day, t = 86400, 1893456000 + 80000
    def way(a, b, gaps=()):          # a path heard every tenth of the way, but for the steps named
        return ar.polyline([[round(100 * x) for x in co.along(co.AT[a], co.AT[b], i / 10)] for i in range(11) if i not in gaps])
    row = lambda ago, plane, path: [t - ago * day, 0, plane + " X-TEST", path, "??", t - ago * day]
    silent = range(1, 10)
    ways = {"LHRFCO": {"ZZ1": [row(0, "A320", ""), row(3, "A320", way("LHR", "FCO"))]},              # heard some days before
            "DXBCPT": {"ZZ2": [row(0, "B77W", way("DXB", "CPT", silent)), row(2, "B77W", way("DXB", "CPT", silent))]},   # never heard on the way
            "JFKLHR": {"ZZ3": [row(0, "B77W", way("JFK", "LHR", silent))]},                          # the winds give it
            "EWRHKG": {"ZZ4": [row(0, "A359", "")]}, "JFKHKG": {"ZZ5": [row(1, "A359", way("JFK", "HKG"))]},             # from airports nearby
            "LHRJFK": {"FX6": [row(0, "B77L", "")], "ZZ7": [row(0, "B77F", "")]}}                    # freight
    seats, have = co.routes(ways)
    assert seats == {("LHR", "FCO"): 178, ("DXB", "CPT"): 350, ("JFK", "LHR"): 350, ("EWR", "HKG"): 300}, seats
    assert have == set(seats) - {("DXB", "CPT")}, have
    assert set(ar.followable(ways)) == {"LHRFCO", "JFKHKG"}, ar.followable(ways)
    assert ("LHR", "FCO") in co.routes({"LHRFCO": {"": [row(0, "A320", way("LHR", "FCO"))]}}, ["LHRFCO"])[1]     # only the newest flights without a number are kept
    assert ("LHR", "FCO") not in co.routes({"LHRFCO": {"": [row(0, "A320", way("LHR", "FCO"))]}})[1]
    assert abs(co.share(seats, lambda a, b: (a, b) in have) - 828 / 1178) < 1e-9
    assert co.heard(ways)["LHR", "FCO"] == 356 and ("LHR", "JFK") not in co.heard(ways)
    assert co.listed({"l": {"from": {"LHR": {"JFK": "BA1,2|VS3"}}}}) == {("LHR", "JFK"): 3}
    drawn = {c for p in glob.glob(os.path.join(co.SITE, "ground", "*.gz")) for c in [os.path.basename(p)[:3]]}
    with open(os.path.join(TOOLS, "airport_list.txt")) as f:
        want = set(f.read().split())
    assert drawn == want, sorted(drawn ^ want)[:20]


def test_routes_of_every_flight():
    """tools/all_routes.py on a made-up day and a half, and the page reading what it writes (tests/ways.mjs)."""
    import gzip
    import multiprocessing
    import shutil
    import subprocess
    sys.path.insert(0, TOOLS)
    import all_routes as ar
    now = 1893456000 + 86400 * 2 + 40000                    # 3 January 2030
    day1, day2 = 1893456000, 1893456000 + 86400
    ap = {a[0]: (a[3], a[4]) for a in json.load(open(os.path.join(os.path.dirname(ar.HERE), "site", "airports.json"), encoding="utf-8"))["airports"]}

    def leg(a, b, t0, hours, call, seen=(0, 1)):             # a straight line, a point a minute, up to 37,000 ft and down
        n, out, (p, q) = int(hours * 60), [], (ap[a], ap[b])
        dlon = (q[1] - p[1] + 540) % 360 - 180
        for i in range(n + 1):
            f = i / n
            if seen[0] <= f <= seen[1]:
                out.append([t0 + i * 60, p[0] + (q[0] - p[0]) * f, (p[1] + dlon * f + 540) % 360 - 180, max(200, round(min(i, n - i, 20) / 20 * 37000)), 0, 0, 0, 0, {"flight": call + "  "} if i % 5 == 0 else None])
        return out

    def trace(hexa, rows, day):
        rows = [[r[0] - day, *r[1:]] for r in sorted(rows, key=lambda r: r[0]) if day <= r[0] < day + 86400]
        return hexa, gzip.compress(json.dumps({"icao": hexa, "r": "X-" + hexa.upper(), "t": "B77W", "timestamp": day, "trace": rows}).encode())
    planes = {"aa0001": leg("LHR", "JFK", day1 + 3600, 8, "TST0123") + [[day1 + 3600 + 8 * 3600 + 60, 40.64, -73.78, "ground"]] + leg("JFK", "LHR", day1 + 60000, 12, "TST124"),   # over midnight
              "aa0002": leg("LHR", "JFK", day2 + 3600, 8, "TST123"),
              "aa0003": leg("LHR", "JFK", day2 + 7200, 8, "TST9AB"),                       # not the number on the ticket
              "aa0004": leg("LAX", "NRT", day2 + 100, 11, "TST55", (0, 0.985)),            # lost before Tokyo, over the date line; listed below
              "aa0005": leg("LAX", "NRT", day2 + 100, 11, "TST56", (0, 0.985)),            # not listed, but the airline flies there
              "aa0006": leg("LHR", "JFK", day2 + 100, 8, "N123AB"),                        # not an airline
              "aa0007": leg("SIN", "BKK", day2 + 100, 2.5, "TST7QQ", (0, 0.92)),           # lost coming down, number unknown: where the airline flies
              "aa0008": leg("SIN", "BKK", day2 + 100, 2.5, "TST8QQ", (0.08, 1)),           # not heard until it climbed
              "aa0009": leg("SIN", "BKK", day2 + 100, 2.5, "TST9QQ", (0, 0.8))}            # lost in cruise: it may have gone anywhere
    days = {"2030.01.01": day1, "2030.01.02": day2}

    def source(day):
        if day not in days:
            raise LookupError("not published")
        return [t for t in (trace(h, r, days[day]) for h, r in planes.items()) if len(t[1]) > 200]
    lists = {"L": {"airlines": {"TST": ["ZZ", "Test Air"]}, "from": {"LAX": {"NRT": "TST55"}, "LHR": {"JFK": "TST123"}, "SIN": {"BKK": "TST1", "HKT": "TST2"}}}}
    with tempfile.TemporaryDirectory() as d:
        w, o = os.path.join(d, "w"), os.path.join(d, "o")
        multiprocessing.set_start_method("forkserver", force=True)   # as on GitHub's machines, where workers start with nothing
        assert ar.due(w, now) and ar.read(w, now, source, numbers=lists, least=1) == 2
        assert not ar.due(w, now) and ar.read(w, now, source, numbers=lists, least=1) == 0
        multiprocessing.set_start_method(None, force=True)
        ways = ar.saved(w)["ways"]
        assert sorted(ways) == ["JFKLHR", "LAXNRT", "LHRJFK", "SINBKK"] and len(ways["SINBKK"][""]) == 2 and sorted(ways["LHRJFK"]) == ["", "ZZ123"] and sorted(ways["LAXNRT"]) == ["ZZ55", "ZZ56"], ways
        assert [r[0] for r in ways["LHRJFK"]["ZZ123"]] == [day2 + 3600, day1 + 3600]
        over, = ways["JFKLHR"]["ZZ124"]                      # one flight, though in two days' files
        assert over[:3] == [day1 + 60000, day1 + 60000 + 12 * 3600, "B77W X-AA0001"], over
        assert ways["LAXNRT"]["ZZ55"][0][1] == 0             # its landing wasn't seen
        ar.publish(o, w)
        assert len(os.listdir(o)) == ar.BUCKETS + 3 and re.fullmatch("([A-Z]{6}[0-9])*", json.load(open(os.path.join(o, "pairs.json"))))
        assert json.load(open(os.path.join(o, "noZ.json"))) == {"ZZ": "55LAXNRT,56LAXNRT,123LHRJFK,124JFKLHR"}      # which way each number flew
        assert ar.near(44.86, 20.2, 2500) == "BEG" and ar.near(*ap["BEG"], 400) == "BEG"      # not the air base 15 km from it
        assert ar.near(*ap["LGW"], 200, {"LHR"}) == "LGW" and ar.near(0, 0, 200) is None
        if shutil.which("node"):
            r = subprocess.run(["node", os.path.join(os.path.dirname(os.path.abspath(__file__)), "ways.mjs"), o], capture_output=True, text=True)
            assert r.returncode == 0 and "FAIL" not in r.stdout, r.stdout + r.stderr


def test_terrain_one_sharpness():
    """Which terrain tiles a view draws, also on a 4K screen (tests/terrain.mjs)."""
    import shutil
    import subprocess
    if not shutil.which("node"):
        print("  skipped: no node")
        return
    here = os.path.dirname(os.path.abspath(__file__))
    r = subprocess.run(["node", os.path.join(here, "terrain.mjs")], capture_output=True, text=True)
    assert r.returncode == 0 and "FAIL" not in r.stdout, r.stdout + r.stderr


def test_extrapolate_past_forecast():
    """A flight after the last forecast map: the last map carried forward along the route (tests/extrapolate.mjs)."""
    import shutil
    import subprocess
    if not shutil.which("node"):
        print("  skipped: no node")
        return
    here = os.path.dirname(os.path.abspath(__file__))
    r = subprocess.run(["node", os.path.join(here, "extrapolate.mjs")], capture_output=True, text=True)
    assert r.returncode == 0 and "FAIL" not in r.stdout, r.stdout + r.stderr


def test_flown_routes():
    """tools/flown_routes.py: a made-up takeoff and landing at a real airport, cut, told apart by runway and grouped."""
    try:
        import numpy  # noqa: F401
    except ImportError:
        return
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tools"))
    import flown_routes as fr
    c, (end, ax, ay, ux, uy, n) = "LAX", next(e for e in fr.ends("LAX") if e[0] == "25R")
    o, elev = fr.ORIGIN[c], fr.INFO[c][0]

    def point(t, along, side, ft):         # metres out from the threshold along the runway, and right of it
        x, y = ax + along * ux + side * uy, ay + along * uy - side * ux
        return [t, o[0] + y / 110574, o[1] + x / (fr.math.cos(fr.math.radians(o[0])) * 111320), "ground" if ft is None else ft + elev]
    out = [point(i * 10, n + i * 1000, max(0, i - 20) * 500, 300 + i * 150) for i in range(120)]
    trace = out + [point(5000 + i * 10, -(120 - i) * 1000, min(0, (i - 90) * 200), (120 - i) * 170) for i in range(120)] + [point(6200 + i, 200 + 60 * i, 0, None) for i in range(6)]
    trace = [[*p, 0, 0, 0, 0, {"flight": "TST123  "} if i % 9 == 4 else None] for i, p in enumerate(trace)]

    def seen(**plane):
        return fr.one_aircraft(json.dumps({"trace": trace, "t": "B738", **plane}).encode(), {"TST"})
    got = seen()
    assert [g[:4] for g in got] == [("LAX", "25R", 0, fr.AIRLINE), ("LAX", "25R", 1, fr.AIRLINE)], got
    dep, arr = got[0][4], got[1][4]
    # freighters and airlines not on the list count as other flights, military ones not at all
    assert [g[3] for g in seen(t="MD11")] == [g[3] for g in fr.one_aircraft(json.dumps({"trace": trace}).encode(), {"ZZZ"})] == [fr.OTHER] * 2
    assert seen(dbFlags=1) == []
    assert all(abs(fr.math.hypot(*g[-1][:2]) - fr.RADIUS) < 400 for g in (dep, arr)), "cut on the circle"
    ways = fr.group([(fr.finish(c, "25R", 0, dep), 250)] * 5 + [(None, 10)])
    assert len(ways) == 1 and ways[0][0] == 5 and ways[0][2][17] == 5 and ways[0][1][0][:2] == [round(ax), round(ay)], ways
    # last heard abeam the runway: brought in by a base leg, marked as a guess, onto the centreline
    lost = fr.finish(c, "25R", 1, [[round(ax), round(ay), 0, 0], [round(ax - 1000 * ux), round(ay - 1000 * uy), 170, 0], [round(ax + 20000 * ux + 30000 * uy), round(ay + 20000 * uy - 30000 * ux), 7000, 1]])
    assert [p[3] for p in lost[:3]] == [0, 0, 1] and all(p[3] for p in lost[2:]) and [p[2] for p in lost] == sorted(p[2] for p in lost), lost
    h = [fr.math.atan2(q[0] - p[0], q[1] - p[1]) for p, q in zip(lost, lost[1:])]
    assert all(fr.math.cos(b - a) > 0.8 for a, b in zip(h, h[1:])), f"no corners in the guess: {lost}"
    # taxiing back the other way after landing doesn't make it the other end's
    taxi = [[6300 + i * 5, *fr.metres(c, *point(0, 2500 - 60 * i, 200, 0)[1:3]), None] for i in range(20)]
    down = [[6000 - i * 10, *fr.metres(c, *point(0, -i * 700, 0, 0)[1:3]), i * 120] for i in range(20)]
    assert fr.match(c, taxi[::-1] + down, True) == "25R"
    # a hold at 9,000 ft is cut out of a landing, and one flown low isn't
    ring = [[round(30000 + 6000 * fr.math.sin(a / 2)), round(6000 - 6000 * fr.math.cos(a / 2)), 9000, 0] for a in range(14)]
    held = [[0, 0, 0, 0], [15000, 0, 4600, 0], *ring, [50000, 100, 11000, 0], [83000, 0, 16000, 0]]
    assert fr.turning(held)[1] > 300 > 60 > fr.turning(fr.unhold(held))[1], fr.unhold(held)
    # first heard in the air beside the runway: not its takeoff
    assert fr.finish(c, "25R", 0, [[round(ax + n * ux + 900 * uy), round(ay + n * uy - 900 * ux), 700, 0], *dep[5:]]) is None


def test_ils_approaches():
    """The route's ends paired with runways and landings flown as an ILS (tests/ils.mjs)."""
    import shutil
    import subprocess
    if not shutil.which("node"):
        print("  skipped: no node")
        return
    here = os.path.dirname(os.path.abspath(__file__))
    r = subprocess.run(["node", os.path.join(here, "ils.mjs")], capture_output=True, text=True)
    assert r.returncode == 0 and "FAIL" not in r.stdout, r.stdout + r.stderr


def test_airport_places():
    """The airport map's files, layouts too, are whole and its names don't touch (tests/places.mjs)."""
    import shutil
    import subprocess
    if not shutil.which("node"):
        print("  skipped: no node")
        return
    here = os.path.dirname(os.path.abspath(__file__))
    r = subprocess.run(["node", os.path.join(here, "places.mjs")], capture_output=True, text=True)
    assert r.returncode == 0 and "FAIL" not in r.stdout, r.stdout + r.stderr


def test_altitude_from_cabin_pressure():
    """A barometer reading typed in flight becomes a cruise altitude (tests/baro.mjs)."""
    import shutil
    import subprocess
    if not shutil.which("node"):
        print("  skipped: no node")
        return
    here = os.path.dirname(os.path.abspath(__file__))
    r = subprocess.run(["node", os.path.join(here, "baro.mjs")], capture_output=True, text=True)
    assert r.returncode == 0 and "FAIL" not in r.stdout, r.stdout + r.stderr


def test_profile_drawn_smoothly():
    """The altitude profile's picture has no bars and loses no rough air (tests/profile.mjs)."""
    import shutil
    import subprocess
    if not shutil.which("node"):
        print("  skipped: no node")
        return
    here = os.path.dirname(os.path.abspath(__file__))
    r = subprocess.run(["node", os.path.join(here, "profile.mjs")], capture_output=True, text=True)
    assert r.returncode == 0 and "FAIL" not in r.stdout, r.stdout + r.stderr


def test_map_keeps_up_with_the_sliders():
    """The jet stream's values, and which forecast maps a drag fetches and keeps (tests/slider.mjs)."""
    import shutil
    import subprocess
    if not shutil.which("node"):
        print("  skipped: no node")
        return
    here = os.path.dirname(os.path.abspath(__file__))
    r = subprocess.run(["node", os.path.join(here, "slider.mjs")], capture_output=True, text=True)
    assert r.returncode == 0 and "FAIL" not in r.stdout, r.stdout + r.stderr


def test_status_names_the_longest_spell():
    """Before takeoff: the worst category of the flight and its longest spell (tests/status.mjs)."""
    import shutil
    import subprocess
    if not shutil.which("node"):
        print("  skipped: no node")
        return
    here = os.path.dirname(os.path.abspath(__file__))
    r = subprocess.run(["node", os.path.join(here, "status.mjs")], capture_output=True, text=True)
    assert r.returncode == 0 and "FAIL" not in r.stdout, r.stdout + r.stderr


def test_altitudes_and_positions_kept():
    """Each altitude set by hand holds from when it was set; the route goes through every entered position (tests/altitudes.mjs)."""
    import shutil
    import subprocess
    if not shutil.which("node"):
        print("  skipped: no node")
        return
    here = os.path.dirname(os.path.abspath(__file__))
    r = subprocess.run(["node", os.path.join(here, "altitudes.mjs")], capture_output=True, text=True)
    assert r.returncode == 0 and "FAIL" not in r.stdout, r.stdout + r.stderr


def test_quickest_way_for_the_winds():
    """An unheard stretch over the North Pacific or North Atlantic goes by the winds, marked as a guess (tests/wind_route.mjs)."""
    import shutil
    import subprocess
    if not shutil.which("node"):
        print("  skipped: no node")
        return
    here = os.path.dirname(os.path.abspath(__file__))
    r = subprocess.run(["node", os.path.join(here, "wind_route.mjs")], capture_output=True, text=True)
    assert r.returncode == 0 and "FAIL" not in r.stdout, r.stdout + r.stderr


def test_land_over_the_date_line():
    """A coast over the 180th meridian leaves no band without land across the flat map (tests/land.mjs)."""
    import shutil
    import subprocess
    if not shutil.which("node"):
        print("  skipped: no node")
        return
    here = os.path.dirname(os.path.abspath(__file__))
    r = subprocess.run(["node", os.path.join(here, "land.mjs")], capture_output=True, text=True)
    assert r.returncode == 0 and "FAIL" not in r.stdout, r.stdout + r.stderr


def test_volcanic_ash_advisory():
    """A Tokyo VAAC advisory's text (real format, 14 Dec 2026) becomes four ash clouds with times and heights."""
    import sys
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tools"))
    import vaac
    txt = ("FVFE01 RJTD 140600<BR>VA ADVISORY<BR>DTG: 20261214/0600Z<BR>VAAC: TOKYO<BR>VOLCANO: SHEVELUCH 300270<BR>PSN: N5639 E16122<BR>"
           "ADVISORY NR: 2026/414<BR>OBS VA DTG: 14/0520Z<BR>OBS VA CLD: SFC/FL140 N5640 E16116 - N5659 E16129 - N5651 E16144 - <BR>"
           "N5635 E16123 MOV NE 10KT<BR>FCST VA CLD +6 HR: 14/1120Z SFC/FL140 N5758 E16248 - N5657 E16236 - <BR>N5638 E16116 - N5828 E16132<BR>"
           "FCST VA CLD +12 HR: 14/1720Z SFC/FL140 N5916 E16329 - N5743 E16310 - N5639 E16126<BR>"
           "FCST VA CLD +18 HR: 14/2320Z NO VA EXP<BR>RMK: NIL<BR>NXT ADVISORY: 20261214/1200Z=<BR>")
    a = vaac.parse(txt)
    assert a["volcano"] == "Sheveluch" and not a["ended"] and a["pos"] == [56.65, 161.37]
    assert [(c["fcst"], c["top"], len(c["pts"])) for c in a["clouds"]] == [(0, 14000, 4), (6, 14000, 4), (12, 14000, 3)]
    assert a["clouds"][0]["t"] == 1797225600 and a["clouds"][1]["t"] == 1797247200     # 14 Dec 05:20Z and 11:20Z
    w = vaac.as_warnings(a, 1797247200)                    # at 11:20Z the observed cloud (valid to 08:20Z) has gone
    assert [x["fcst"] for x in w] == [6, 12] and all(x["hazard"] == "VA" and x["vaa"] for x in w)
    assert w[0]["pts"][0] == [57.97, 162.8]
    assert vaac.parse(txt.replace("20261214/1200Z=", "NO FURTHER ADVISORIES="))["ended"]


def test_pilot_reports():
    """Report intensities map to the page's categories, and a full box (400, the API's cap) is split in four."""
    import sys
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tools"))
    import pireps
    assert [pireps.category(x) for x in ("NEG", "SMTH-LGT", "LGT", "LGT-MOD", "MOD", "MOD-SEV", "SEV", "", None)] == [0, 0, 1, 1, 2, 2, 3, None, None]
    assert pireps.category("LGT", "MOD") == 2
    pireps.time.sleep = lambda s: None
    calls = []

    def fake(box):
        calls.append(box)
        n = pireps.CAP if box[2] - box[0] >= 180 else 3
        return [{"lat": (box[0] + box[2]) / 2, "lon": (box[1] + box[3]) / 2 + i, "obsTime": 100 + i, "fltLvl": 340, "tbInt1": "MOD", "rawOb": "x"} for i in range(n)]
    out = pireps.collect(fake)
    assert len(calls) == 5 and len(out) == 12 and all(v[4] == 2 and v[2] == 340 for v in out.values())



def test_accuracy_score():
    """Reports are tied to the flight that made them, read against the maps out at takeoff, and only counts are kept. Made-up flights."""
    import tempfile
    sys.path.insert(0, TOOLS)
    import accuracy as ac
    day = datetime(2026, 12, 12, tzinfo=timezone.utc)
    t0 = int(day.timestamp())
    levels = list(g.WAFS_LEVELS)
    assert ac.unpack(ac.ar.polyline([(5000, -100), (4990, 200), (-3, 17900)])) == [(5000, -100), (4990, 200), (-3, 17900)]
    row = [0.0] * 8
    rough = [0.0] * 5 + [0.21, 0.0, 0.0]
    assert math.isclose(ac.shown(row, row, 0.5, 340), ac.CALM) and math.isclose(ac.shown(rough, rough, 0.3, 340), 0.21)
    assert math.isclose(ac.shown(rough, rough, 0, 365), (0.21 + ac.CALM) / 2) and ac.shown(row, rough, 1, 340) == 0.21
    assert [ac.grade(v) for v in (0.12, 0.14, 0.2, 0.45)] == [0, 1, 2, 3]
    # a map: rough air at FL340 north of 45N and west of 90W; which runs are asked for is noted
    asked = []

    def fetch(run, h):
        asked.append((run, h))
        lon = (np.arange(900) + 0.5) / 900 * 2 * g.WAFS_LON - g.WAFS_LON
        img = np.zeros((600, 900))
        r, _ = g.wafs_pixels(np.array([45.0]), np.array([0.0]))
        img[:r[0], lon < -90] = 0.25
        return {fl: img if fl == 340 else img * 0 for fl in levels}
    m = ac.Maps(fetch)
    t = t0 + 13 * 3600
    assert ac.grade(m.read(50, -100, 340, t, t)) == 2 and ac.grade(m.read(50, -80, 340, t, t)) == 0
    assert asked == [(day + timedelta(hours=6), 6), (day + timedelta(hours=6), 9)]      # the newest run with F06 or later
    asked.clear()
    m.read(50, -100, 340, t, t0 + 4 * 3600)                                             # taking off at 04Z: the run of 18Z the day before
    assert asked == [(day - timedelta(hours=6), 18), (day - timedelta(hours=6), 21)]
    # one flight, flown the day before too, further south; and another type beside it
    pl = lambda pts: ac.ar.polyline([(round(a * 100), round(b * 100)) for a, b in pts])
    fl = ac.ar.polyline([(0, 1), (100, 34), (900, 34), (1000, 1)])
    ac.ar.AIRPORTS.update({"XXA": (50.0, -120.0, 0), "XXB": (50.0, -80.0, 0)})
    ac.ar.NAMES["TST"] = "ZZ"
    north, south = pl([(50, -120 + 2 * k) for k in range(21)]), pl([(50 - 8 * math.sin(math.pi * k / 20), -120 + 2 * k) for k in range(21)])
    now = [t0 + 36000, t0 + 48000, "B738 X-TEST", north, fl, t0 + 36000]
    ways = {"XXAXXB": {"ZZ235": [now, [t0 - 50400, t0 - 38400, "B738 X-TEST", south, fl, t0 - 50400]], "ZZ9": [[t0 + 36000, t0 + 48000, "A320 X-TESU", north, fl, t0 + 36000]]}}
    way = ac.Way([(50, -120), (50, -80)])
    lat, lon = way.at(0.5)
    assert abs(lat - 50) < 0.01 and abs(lon + 100) < 0.1
    rep = [50.0, -100.0, 340, t0 + 42000, 2, "B738", ""]
    F = ac.Flights(ways, t0)
    assert [F.rows[F.of(r)][4] if F.of(r) is not None else None for r in (rep, rep[:5] + ["A320", ""], rep[:5] + ["", "TST235"], rep[:5] + ["C172", ""], rep[:3] + [t0 + 45500, 2, "B738", ""],
                                                                        rep[:2] + [250, t0 + 42000, 2, "B738", ""])] == ["ZZ235", "ZZ9", "ZZ235", None, None, None]
    ways["XXAXXB"]["ZZ7"] = [list(now)]                                                   # the same type at the same place: it isn't clear which
    assert ac.Flights(ways, t0).of(rep) is None
    del ways["XXAXXB"]["ZZ7"]
    got = ac.score(day, ways, [rep, [50.0, -70.0, 340, t0 + 42000, 0, "GLF5", ""]], ac.Maps(fetch))
    assert (got["reports"], got["tied"], got["flights"]) == (2, 1, 1) and got["point"][2][2] == got["point"][0][0] == 1
    assert got["here"][2][2] == 1 and got["route"][2][0] == 1 and got["straight"][2][2] == 1     # the way flown the day before was out of the rough air
    assert "ZZ235" not in json.dumps(got) and "X-TEST" not in json.dumps(got)
    # a full box is asked again in quarters
    calls = []
    ac.split_box(lambda e, a, b: calls.append(b) or [{}] * (400 if b[2] - b[0] > 20 else 3), "", 1, (0, 0, 40, 40))
    assert len(calls) == 5
    # the file: a line a day, days already in it aren't scored again, and the page's sums
    import contextlib
    import io
    with tempfile.TemporaryDirectory() as d, contextlib.redirect_stdout(io.StringIO()):       # its notices are for real days
        path, seen = os.path.join(d, "a.json"), []
        one = lambda x, w: seen.append(x) or {"day": x.strftime("%Y-%m-%d"), "reports": 4, "point": [[1, 1, 0, 0], [0] * 4, [0, 1, 1, 0], [0] * 4]}
        assert ac.run(path, d, day + timedelta(days=1, hours=5), one) == ac.DAYS and seen[0] == day
        assert ac.run(path, d, day + timedelta(days=2, hours=5), one) == 1 and seen[-1] == day + timedelta(days=1)
        text = open(path, encoding="utf-8").read()
        assert len(text.splitlines()) == ac.DAYS + 3
        ac.publish(os.path.join(d, "out"), text)
        doc = json.load(open(os.path.join(d, "out", "index.json")))
    assert doc["days"] == ac.DAYS + 1 and doc["reports"] == 4 * doc["days"] and doc["to"] == "2026-12-13" and ac.percent(doc["point"]) == (50, 50)


def test_watch_runs():
    """The watcher asks for a refresh while any time of the site's copy could be better, not only when its newest run is old."""
    sys.path.insert(0, TOOLS)
    import watch_runs as w
    from datetime import datetime, timedelta, timezone
    now, run = datetime(2030, 1, 15, 7, 30, tzinfo=timezone.utc), datetime(2030, 1, 15, 0, tzinfo=timezone.utc)
    assert w.newest_complete(now, lambda url: "20300115_00_F48_" in url) == run   # synthetic: only the 00Z run's last storm image is out
    T = [{"utc": (run + timedelta(hours=h)).strftime("%Y-%m-%dT%H:%M:%SZ"), "run": "2030-01-15T00Z" if h >= 6 else "2030-01-14T18Z", "storms": True} for h in range(0, 49, 3)]
    assert w.lacking({"times": T}, run) == 0
    half = [dict(t, run="2030-01-14T18Z") if i == 9 else dict(t, storms=False) if i == 12 else t for i, t in enumerate(T)]
    assert w.lacking({"times": half}, run) == 2                    # copied while the run was coming out: one time older, one without storms
    assert w.lacking({"times": T[:-2]}, run) == 1 and w.lacking(None, run) == 1 and w.lacking(None, None) == 0
    assert w.lacking({"times": T}, run - timedelta(hours=6)) == 0
    assert 180 < w.due(now, run) < 190                             # the 06Z run is due about 10:35Z
    assert w.lists_age({"fetched": now.timestamp() - 3000}, now) == 50 and w.lists_age(None, now) == 0

    def look(at, site, warnings_min):                      # one start of the watcher on a clock of its own: (what it asked for, minutes it stayed)
        clock, asked = [at], []
        class Clock(datetime):
            @classmethod
            def now(cls, tz=None):
                return clock[0]

        def published(_, path):                                    # a refresh is live 6 min after it's asked for
            live = [t for t in asked if clock[0] - t >= timedelta(minutes=6)]
            if path.startswith("sigmet"):
                return {"fetched": (live[-1] if live else at - timedelta(minutes=warnings_min)).timestamp()}
            return {"times": T if live and live[-1] >= run + timedelta(hours=4, minutes=47) else site}
        keep = w.datetime, w.newest_complete, w.site_json, w.dispatch, w.time, sys.argv
        w.datetime, w.site_json = Clock, published
        w.newest_complete = lambda n: run if n >= run + timedelta(hours=4, minutes=47) else run - timedelta(hours=6)
        w.dispatch = lambda repo, kind: asked.append(clock[0]) or True
        w.time = type("t", (), {"time": staticmethod(lambda: clock[0].timestamp()), "sleep": staticmethod(lambda s: clock.__setitem__(0, clock[0] + timedelta(seconds=s)))})
        sys.argv = ["watch_runs.py", "--site", "x", "--repo", "y"]
        try:
            assert w.main() == 0
        finally:
            w.datetime, w.newest_complete, w.site_json, w.dispatch, w.time, sys.argv = keep
        return [a.strftime("%H:%M") for a in asked], (clock[0] - at).total_seconds() / 60
    older = [dict(t, utc=(run + timedelta(hours=h - 6)).strftime("%Y-%m-%dT%H:%M:%SZ"), run="2030-01-14T18Z") for h, t in zip(range(0, 49, 3), T)]
    at = lambda h, m: run + timedelta(hours=h, minutes=m)
    assert look(at(2, 0), older, 20) == ([], 0)                 # nothing new and nothing due: it ends at once
    assert look(at(2, 0), older, 70) == (["02:00"], 0)          # old warnings: asks, and ends
    asked, stayed = look(at(3, 45), older, 20)                  # the run is due within the hour: stays until the site has it
    assert asked == ["04:17", "04:49"] and stayed == 72, (asked, stayed)   # and asks once on the way, when the warnings get old


def test_levels_between_the_maps():
    """The levels between the official ones: a plain line without GFS, and with it more where the estimate has more."""
    import numpy as np
    a = lambda *v: np.array(v, "float32")
    plain = g.between(a(0.21, 0.21, 0, 0), a(0.21, 0, 0, 0.15), 0.5)
    assert np.allclose(plain, [0.21, 0.17, 0, 0], atol=1e-6)                       # calm counts as 0.12; under 0.14 is blank
    lo, hi, e0, e1 = a(0.21, 0), a(0.21, 0), a(0.2, 0.1), a(0.2, 0.1)
    same = g.between(lo, hi, 0.5, (e0, a(0.2, 0.1), e1))
    more = g.between(lo, hi, 0.5, (e0, a(0.3, 0.25), e1))
    assert np.allclose(same, [0.21, 0], atol=1e-6) and more[0] > 0.25 and more[1] >= 0.17
    edr = {fl: np.full((6, 9), 0.15 if fl == 340 else 0, "float32") for fl in g.WAFS_LEVELS}
    full = g.add_between(edr)
    assert list(full) == sorted([*g.WAFS_LEVELS, *g.BETWEEN]) and set(edr) == set(g.WAFS_LEVELS)
    t = g.mirror_tile({fl: np.zeros((600, 900)) for fl in full}, None)
    assert t.shape == ((2 * 11 + 1) * 600, 900)


def test_levels_between_learned():
    """The learned way: the model's answers become the maps' steps, nothing where no rough air is near, and never the held-back level."""
    import numpy as np
    cuts = [[0.15, 0.13], [0.17, 0.15], [0.21, 0.19]]
    assert np.allclose(g.between_values(np.array([0.1, 0.13, 0.16, 0.5]), cuts), [0, 0.15, 0.17, 0.21])
    shape = (g.WAFS_SIZE[1], g.WAFS_SIZE[0]); edr = {fl: np.zeros(shape, "float32") for fl in g.WAFS_LEVELS}
    for fl in (300, 340, 390):
        edr[fl][200:260, 0:40] = 0.21
    est = {fl: np.full(shape, 0.05, "float32") for fl in (*g.BETWEEN, *g.BETWEEN_BY)}
    parts = {fl: np.ones((len(g.BETWEEN_PARTS), *shape), "float32") * fl for fl in est}
    X = g.between_inputs(edr, est, parts, 320)
    col = lambda n: X[:, g.BETWEEN_INPUTS.index(n)].reshape(shape)
    assert X.shape == (shape[0] * shape[1], len(g.BETWEEN_INPUTS)) and np.allclose(col("p shear"), 320) and np.allclose(col("d below shear"), 20)
    assert col("below max")[230, -1] > 0.2 and col("share")[0, 0] == 0.5            # neighbours across 180 degrees count
    held = g.between_inputs({**edr, 340: edr[340] + 1}, est, {**parts, 390: parts[390]}, 340)
    assert np.array_equal(held, g.between_inputs(edr, est, parts, 340))            # what is being learned never leaks in

    class Model:
        asked = 0

        def predict(self, x):
            Model.asked += len(x)
            return np.full(len(x), 0.2)
    full = g.add_between(edr, est, parts, (Model(), cuts))
    assert list(full) == sorted([*g.WAFS_LEVELS, *g.BETWEEN]) and abs(full[320][230, 5] - 0.21) < 1e-6 and full[320][500, 500] == 0
    assert 0 < Model.asked < shape[0] * shape[1] * 3 / 20


def test_flow_between_maps():
    """A narrow band that jumps its own width between two maps is followed, across 180 degrees too; a still one stays."""
    import base64
    import numpy as np

    def band(x):
        a = np.zeros((150, 360), "float32")
        a[100:125, [(x + k) % 360 for k in range(3)]] = 20
        return a
    f = g.flow(band(358), band(3))
    assert f.shape == (25, 60, 2) and abs(f[18, 59, 0] - 5) < 0.5 and abs(f[18, 59, 1]) < 0.3
    assert abs(g.flow(band(100), band(100))).max() < 0.25 and not g.flow(band(0) * 0, band(0) * 0).any()
    b = base64.b64decode(g.flow_text(f))
    assert len(b) == 25 * 60 * 2 and abs((b[(18 * 60 + 59) * 2] - 128) / 16 - 5) < 0.5
    # read from files: the levels asked for only, and a pair already published isn't worked out again
    tile = np.zeros((2, 600, 900), "uint8"); tile[1, 200:220, 300:310] = 32
    s = g.flow_sum(tile.reshape(-1, 900), [1])
    assert s.shape == (150, 360) and s.max() == 20 and not g.flow_sum(tile.reshape(-1, 900), [0]).any()
    old = [{"utc": "2030-01-15T00:00:00Z", "file": "a", "flow": "kept"}, {"utc": "2030-01-15T03:00:00Z", "file": "b"}]
    new = [{k: v for k, v in x.items() if k != "flow"} for x in old]
    g.add_flow(new, "/nowhere", [0], old)
    assert new[0]["flow"] == "kept" and "flow" not in new[1]


def test_map_half_way():
    """One more map half way between two: rough air moved half the way, the model asked only where something is near, the page's own rule
    low down, and a map made from the same two files taken over instead of made again."""
    import gzip
    import tempfile
    import types
    H, W = g.WAFS_SIZE[1], g.WAFS_SIZE[0]
    way = np.zeros((25, 60, 2)); way[..., 0] = 4
    east, down = g.flow_pixels(way)
    assert abs(east - 4 * W / (2 * g.WAFS_LON)).max() < 1e-3 and not down.any()
    a, b = np.full((H, W), g.CALM, "float32"), np.full((H, W), g.CALM, "float32")
    a[300:310, 895:900] = .3; b[300:310, 5:10] = .3                      # ten pixels on, across 180 degrees
    x, y = g.half_way(a, b, (east, down))
    assert np.allclose(x[305, [0, 4]], .3, atol=.02) and np.allclose(x, y, atol=.02) and abs(g.middle_rule(x, y)[305, 450] - g.CALM) < 1e-6
    levels = [*g.LOW_LEVELS, *sorted([*g.WAFS_LEVELS, *g.BETWEEN])]

    class Booster:
        asked = 0

        def __init__(self, model_str=None):
            pass

        def predict(self, X, num_threads=0):
            Booster.asked += len(X)
            return X[:, 0]
    was = g.fetch_between, sys.modules.get("lightgbm")
    shape = (len(g.BETWEEN_PARTS), H, W)
    g.fetch_between = lambda run, fhr, want, parts=True: ({fl: np.full((H, W), .05, "float32") for fl in want}, {fl: np.zeros(shape, "float32") for fl in want})
    sys.modules["lightgbm"] = types.SimpleNamespace(Booster=Booster)
    try:
        with tempfile.TemporaryDirectory() as tmp:
            def write(name, at):
                t = np.zeros((len(levels) + 2, H, W), "uint8"); t[:len(levels), 300:330, at:at + 30] = 31; t[-1] = 7        # the last two aren't levels
                with open(os.path.join(tmp, name), "wb") as f:
                    f.write(gzip.compress(g.encode_runs(t)))
            write("2030011500_2030011418scgb.gz", 400); write("2030011503_2030011418cgb.gz", 400)
            times = [{"utc": "2030-01-15T00:00:00Z", "file": "2030011500_2030011418scgb.gz", "run": "2030-01-14T18Z"}, {"utc": "2030-01-15T03:00:00Z", "file": "2030011503_2030011418cgb.gz", "run": "2030-01-14T18Z"}]
            g.add_middles(times, tmp, levels, None)
            assert "mid" not in times[0]                                       # no model: the page fills the time itself
            name = "2030011500_2030011418gb-2030011503_2030011418gbh.gz"
            job = (tmp, times[0]["file"], times[1]["file"], name, levels, g.parse_run("2030-01-14T18Z"), 9, ("", [[.15, .14], [.31, .25]]))
            assert g.make_middle(job) == name
            with open(os.path.join(tmp, name), "rb") as f:
                t = g.decode_runs(gzip.decompress(f.read()), len(levels) * H * W).reshape(len(levels), H, W)
            assert (t[:, 315, 415] == 31).all() and not t[:, 100, 100].any() and 0 < Booster.asked < 9 * H * W / 50
            kept, g.site_file = g.site_file, lambda site, folder, n, out, check: n == name
            try:
                g.add_middles(times, tmp, levels, None, "site", [{"mid": name}])
            finally:
                g.site_file = kept
            assert times[0]["mid"] == name and "mid" not in times[1]
    finally:
        g.fetch_between = was[0]
        if was[1]: sys.modules["lightgbm"] = was[1]
        else: del sys.modules["lightgbm"]


def test_maps_half_way_never_hold_up_the_rest():
    """The work runs in new processes (a copy of one where LightGBM used threads waits for ever), and one that doesn't end is given up."""
    import inspect
    assert 'get_context("spawn")' in inspect.getsource(g.add_middles)
    import time
    was, g.MIDDLE_WAIT = g.MIDDLE_WAIT, 0
    times = [{"utc": "2030-01-15T00:00:00Z", "file": "a.gz", "run": "2030-01-14T18Z"}, {"utc": "2030-01-15T03:00:00Z", "file": "b.gz", "run": "2030-01-14T18Z"}]
    t0 = time.time()
    try:
        g.add_middles(times, "/nowhere", [140], ("", []))
    finally:
        g.MIDDLE_WAIT = was
    assert "mid" not in times[0] and time.time() - t0 < 30


def test_maps_half_way_come_in_a_refresh_of_their_own():
    """A refresh publishes NOAA's maps without waiting for the maps half way, and asks for another only when that one has work to do."""
    import json
    import tempfile
    import time
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tools"))
    import learn_middle as lm
    was = os.environ.get("WTD_EXTRA")
    try:
        for v, wait in ((None, False), ("1", False), ("0", True)):
            os.environ.pop("WTD_EXTRA", None)
            if v: os.environ["WTD_EXTRA"] = v
            assert g.middles_wait() is wait
    finally:
        os.environ.pop("WTD_EXTRA", None)
        if was is not None: os.environ["WTD_EXTRA"] = was
    row = lambda h, run="2030-01-14T18Z", **k: {"utc": f"2030-01-15T{h:02}:00:00Z", "run": run, "storms": True, **k}
    with tempfile.TemporaryDirectory() as tmp:
        def due(made, *times):
            for folder, body in (("middle", {"code": lm.CODE, "made": made}), ("wafs", {"times": times})):
                os.makedirs(os.path.join(tmp, folder), exist_ok=True)
                with open(os.path.join(tmp, folder, "index.json"), "w") as f:
                    json.dump(body, f)
            return lm.due(tmp)
        assert lm.due(tmp)                                                    # no model yet
        now = time.time()
        assert due(now, row(0), row(3)) and not due(now, row(0, mid="x"), row(3)) and not due(now, row(0), row(6))
        assert not due(now, row(0, "2030-01-15T00Z"), row(3)) and not due(now, row(0), {**row(3), "storms": False})   # a run still coming in
        assert due(now - 9 * 86400, row(0, mid="x"), row(3))


def test_copy_takes_over_what_is_current():
    """A refresh fetches from NOAA only what is better than the published copy, and never goes back to an older run."""
    import tempfile
    from datetime import datetime, timedelta, timezone
    now = datetime(2030, 1, 15, 5, 0, tzinfo=timezone.utc)
    new, old = datetime(2030, 1, 15, 0, tzinfo=timezone.utc), datetime(2030, 1, 14, 18, tzinfo=timezone.utc)
    flat = lambda v: {fl: np.full((600, 900), v, "float32") for fl in g.WAFS_LEVELS}
    state = {"runs": {old}, "down": False, "asked": []}

    def levels(run, fhr):
        state["asked"].append((run, fhr))
        return None if state["down"] or run not in state["runs"] else flat(0.15 if run == old else 0.23)

    def get(url, **k):
        if "example.invalid" not in url:
            raise RuntimeError("no storm image")                   # the storm image never comes in this test
        return open(os.path.join(site, url.split("?")[0].split("/data/wafs/")[1]), "rb").read()
    saved = g.fetch_wafs_levels, g.http_get, g.http_exists, g.improves.__defaults__
    exists = lambda url: not state["down"] and any(f"/{r:%Y%m%d}_{r:%H}_" in url for r in state["runs"]) and g.WAFS_CB not in url
    g.fetch_wafs_levels, g.http_get, g.improves.__defaults__ = levels, get, (None, exists)
    try:
        with tempfile.TemporaryDirectory() as d:
            site = os.path.join(d, "site")
            first = g.mirror(site, now=now, low=False)
            assert {t["run"] for t in first["times"]} <= {"2030-01-14T18Z"} and first["code"] == g.code_id()
            state["asked"] = []
            again = g.mirror(os.path.join(d, "b"), now=now, low=False, site="https://example.invalid")
            assert again["times"] == first["times"] and not state["asked"]           # nothing new: all of it from the site
            state["runs"] = {old, new}
            third = g.mirror(os.path.join(d, "c"), now=now, low=False, site="https://example.invalid")
            byrun = {t["utc"]: t["run"] for t in third["times"]}
            assert byrun["2030-01-15T06:00:00Z"] == "2030-01-15T00Z" and byrun["2030-01-15T03:00:00Z"] == "2030-01-14T18Z"
            site, state["down"] = os.path.join(d, "c"), True
            fourth = g.mirror(os.path.join(d, "e"), now=now, low=False, site="https://example.invalid")
            assert fourth["times"] == third["times"]                                 # NOAA down: the site's copy, not an older run
            for t in fourth["times"]:
                assert os.path.exists(os.path.join(d, "e", t["file"]))
    finally:
        g.fetch_wafs_levels, g.http_get, g.http_exists, g.improves.__defaults__ = saved


def test_flight_numbers():
    """Suggested numbers: each leg of a route counts, freight airlines, letters and unknown airports are left out, and the published copy is taken over for a week."""
    import io
    import tarfile
    import flight_numbers as fn
    air = "\ufeffCode,Name,ICAO,IATA,PositioningFlightPattern,CharterFlightPattern\nTST,Test Air,TST,ZZ,,\nUPS,Parcels,UPS,5X,,\nNOI,No code,NOI,,,\n"
    head, rows = "\ufeffCallsign,Code,Number,AirlineCode,AirportCodes\n", [("TST", "20", "EGLL-EDDF-KJFK"), ("TST", "3", "EGLL-EDDF"), ("TST", "31B", "EGLL-EDDF"),
        ("UPS", "9", "EGLL-EDDF"), ("NOI", "9", "EGLL-EDDF"), ("TST", "4", "EGLL-XXXX")]
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        for name, text in (("airlines/schema-01/airlines.csv", air), ("routes/schema-01/T/TST-all.csv", head + "".join(f"{a}{n},{a},{n},{a},{r}\n" for a, n, r in rows)), ("aircraft/x.csv", "a\n1\n")):
            m = tarfile.TarInfo("standing-data-main/" + name); m.size = len(text.encode()); tar.addfile(m, io.BytesIO(text.encode()))
    files = fn.by_pair(*fn.read_tar(buf.getvalue()), {"EGLL": "LHR", "EDDF": "FRA", "KJFK": "JFK"})
    assert files == {"L": {"airlines": {"TST": ["ZZ", "Test Air"]}, "from": {"LHR": {"FRA": "TST3,20"}}}, "F": {"airlines": {"TST": ["ZZ", "Test Air"]}, "from": {"FRA": {"JFK": "TST20"}}}}, files
    assert all(fn.freight_airline(c, n) for c, n in (("FDX", "FedEx Express"), ("LCO", "LAN Cargo"), ("ESF", "Estafeta Carga Aérea"), ("VLO", "Varig Logística"), ("CSB", "21 Air")))
    assert not any(fn.freight_airline(c, n) for c, n in (("BAW", "British Airways"), ("TVF", "Transavia France"), ("HXA", "China Express Airlines"), ("CAG", "Cargarian")))
    assert fn.freight_number("CX2071", {"B748"}) and fn.freight_number("KE258", {"B77L"}) and fn.freight_number("LH8160", {"B77L"})      # a passenger airline's freighters
    assert not any(fn.freight_number(*x) for x in (("LH430", {"B748"}), ("ZZ2071", {"B748", "B77W"}), ("ZZ2071", {"?"}), ("ZZ2071", set())))
    with tempfile.TemporaryDirectory() as d:
        path = os.path.join(d, "ways.json.gz")
        with gzip.open(path, "wt") as f:
            json.dump({"ways": {"LHRFRA": {"ZZ3": [[0, 0, "MD11 X-TEST", "", "", 1]], "ZZ20": [[0, 0, "B77W X-TEST", "", "", 1]], "": [[0, 0, "MD11 X-TEST", "", "", 1]]}}}, f)
        assert fn.flown_as_freight(path) == {"ZZ3"} and fn.flown_as_freight(path + "x") == set()
    left = fn.without(json.loads(json.dumps(files)), {"ZZ3"})
    assert left["L"]["from"]["LHR"] == {"FRA": "TST20"} and fn.without(left, {"ZZ20"})["F"]["from"]["FRA"] == {}
    assert fn.by_number(files) == {"noZ": {"TST": ["ZZ", "Test Air", "3LHRFRA,20FRAJFK,20LHRFRA"]}}, fn.by_number(files)
    index, get = {"fetched": 1000, "code": fn.CODE, "letters": ["L"]}, fn.g.http_get
    fn.g.http_get = lambda url, **k: json.dumps(index if url.endswith("index.json") else files["L"]).encode()
    try:
        assert fn.published("https://example.invalid", 2000) == (index, {"L": files["L"]})
        assert fn.published("https://example.invalid", 1000 + fn.KEEP_S) is None and fn.published("", 2000) is None
    finally:
        fn.g.http_get = get


def test_city_weather():
    """Weather in town: the sky's digit, the records taken (the hour itself, not an average), files by letter, the published copy kept for its run."""
    try:
        import numpy as np
    except ImportError:
        return
    import city_wx as cw
    v = lambda *a: np.array(a, float)
    #               clear cloud light heavy storm snow  ice
    got = cw.sky(v(10, 90, 90, 90, 90, 90, 90), v(0, 0, .2, 6, 3, .5, .5), v(0, 2000, 0, 0, 1500, 0, 0), v(0, 1, 0, 0, 0, 1, 0), v(0, 0, 0, 0, 0, 0, 1))
    assert [cw.SKY[k] for k in got] == ["clear", "cloud", "drizzle", "heavy", "storm", "snow", "ice"], got
    idx = "1:0:d=2030010100:PRATE:surface:6-9 hour ave fcst:\n2:50:d=2030010100:PRATE:surface:9 hour fcst:\n3:90:d=2030010100:TCDC:entire atmosphere:9 hour fcst:\n4:120:d=2030010100:TMP:2 m above ground:9 hour fcst:\n"
    assert {k: r.start for k, r in cw.pick(cw.g.parse_idx(idx)).items()} == {"r": 50, "c": 90, "t": 120}
    files = cw.by_letter(["AAA", "ABB", "ZZZ"], 3600, [([1, 2, -3], [0, 5, 9], [10, 20, 30]), ([2, 2, -4], [1, 5, 9], [11, 21, 31])])
    assert files["A"] == {"t0": 3600, "a": {"AAA": [[1, 2], "01", [10, 11]], "ABB": [[2, 2], "55", [20, 21]]}} and files["Z"]["a"]["ZZZ"][0] == [-3, -4]
    index, get = {"code": cw.CODE, "run": "r1", "letters": ["A"]}, cw.g.http_get
    cw.g.http_get = lambda url, **k: json.dumps(index if url.endswith("index.json") else files["A"]).encode()
    try:
        assert cw.published("https://example.invalid", "r1") == (index, {"A": files["A"]}) and cw.published("https://example.invalid", "r2") is None
    finally:
        cw.g.http_get = get


def test_claude_review_is_capped_and_shut_in():
    sys.path.insert(0, TOOLS)
    import claude_review as cr
    assert cr.budget("10") == 10
    for bad in ("0", "-1", "51", "nan", "inf"):
        try:
            cr.budget(bad)
        except ValueError:
            continue
        raise AssertionError(bad)
    form = (cr.ROOT / ".github/workflows/review.yml").read_text()
    for area in cr.AREAS:
        assert f'"{area}"' in form, area
        cmd = cr.command(area, "opus", 10, "r.md")
        assert cmd[cmd.index("--max-budget-usd") + 1] == "10" and "--restricted" in cmd and "Bash" not in cmd[cmd.index("--tools") + 1]
    assert "workflow_dispatch:" in form and not any(w in form for w in ("schedule:", "repository_dispatch:", "pull_request", "push:"))
    assert "sk-ant" not in cr.clean("bad key sk-ant-api03-Ab_c-9 given")


def test_false_jumps_dropped_from_flown_paths():
    import tracks as tr
    line = [[round(60 - 0.1 * i, 2), round(30 - 0.45 * i, 2)] for i in range(60)]     # a point every 27 km, made up
    assert tr.drop_jumps(line) == line
    jumps = {20: [58.4, 24.0], 21: [58.7, 21.9], 23: [57.0, 20.3], 24: [57.2, 21.5]}   # sideways and backwards
    got = tr.drop_jumps([jumps.get(i, p) for i, p in enumerate(line)])
    assert got == [p for i, p in enumerate(line) if i not in jumps], got
    real = line[:30] + [[round(57.1 - 0.23 * i, 2), round(16.95 - 0.1 * i, 2)] for i in range(1, 30)]   # a real turn of 45 degrees stays
    assert tr.drop_jumps(real) == real
    hold = line[:3] + [line[1], line[2]] + line[3:]                                    # so does holding near the airport
    assert tr.drop_jumps(hold) == hold
    assert tr.drop_jumps([]) == [] and tr.drop_jumps(line[:2]) == line[:2]


def bump_trace(shake, turn=0, climb=0, kind="B789", step=64):
    """A made-up aircraft (no real one): 50 min of cruise, a point every 20 s, its vertical rate jumping by `shake` ft/min each time and its speed by a hundredth of that in kt."""
    return json.dumps({"icao": "000000", "t": kind, "timestamp": 1000000 * 86400.0, "trace": [
        [20.0 * i, 10 + i / 100, 20.0, 35000 + climb * i, 480 + shake / 100 * (-1) ** i, 90, 0, step * round((shake * (-1) ** i + 200 * math.sin(i / 30)) / step), None, "adsb_icao", None, None, None, turn] for i in range(150)]}).encode()


def test_maps_saved():
    """A zip a day of NOAA's maps, the oldest first, each day once; one with pictures missing waits while it is new. Made-up pictures."""
    import io, zipfile
    from unittest import mock
    import save_maps as sm
    now, png = datetime(2027, 1, 3, 6, tzinfo=timezone.utc), sm.PNG + b"x" + b"IEND\xaeB`\x82"

    class Store:
        def __init__(self):
            self.kept, self.order = {"maps-2026-12": {"20261231.zip"}}, []

        def names(self, tag):
            return self.kept.get(tag)

        def put(self, tag, path):
            with open(path, "rb") as f:
                self.order.append((tag, zipfile.ZipFile(io.BytesIO(f.read())).namelist()))
            self.kept.setdefault(tag, set()).add(os.path.basename(path))

    def fetch(url):
        if "/20261229/" in url:
            return None                                                                 # NOAA has none of that day
        if "/20261230/" in url and "_F48_" in url or "/20270102/" in url and "_18_F48_" in url:
            return None
        return png
    s = Store()
    with tempfile.TemporaryDirectory() as tmp, mock.patch.object(sm, "DAYS", 5):
        assert sm.run(tmp, now, s, fetch) == 2 and not os.listdir(tmp)
        assert [(t, len(n)) for t, n in s.order] == [("maps-2026-12", 504), ("maps-2027-01", 540)], [(t, len(n)) for t, n in s.order]
        assert s.order[0][1][0] == "20261230_00_F06_wafs_595_edr_m.png" and s.kept["maps-2027-01"] == {"20270101.zip"}
        assert sm.run(tmp, now, s, fetch) == 0                                          # nothing twice; 2 Jan waits for its last map
    import urllib.request
    body = [png[:-3], png]                                                              # cut off, then whole
    with mock.patch.object(urllib.request, "urlopen", lambda *a, **k: io.BytesIO(body.pop(0))), mock.patch.object(sm.time, "sleep", lambda s: None):
        assert sm.get("https://example.invalid/a.png") == png


def test_bumps_from_tracks():
    """The wobble is what jumps from point to point: not a smooth wave, not a climb, not a turn, and jets only."""
    import learn_bumps as lb
    calm, rough = lb.stretches(bump_trace(0)), lb.stretches(gzip.compress(bump_trace(150)))
    assert len(calm) == len(rough) == 3 and max(x[5] for x in calm) < 2 and min(x[5] for x in rough) > 5, (calm, rough)
    assert abs(rough[0][3] - 350) < 1 and lb.TYPES[rough[0][4]] == "B789"
    assert not lb.stretches(bump_trace(150, turn=20)) and not lb.stretches(bump_trace(150, climb=100)) and not lb.stretches(bump_trace(150, kind="C172")) and not lb.stretches(b"no")
    assert not lb.stretches(bump_trace(150, step=32))                                    # another instrument's vertical rate, which jumps in smooth air too
    r = lb.bumpiness(np.array([0, 0, 0, 1, 1, 1]), np.array([1., 2, 3, 30, 20, 10]))
    assert np.allclose(r, [1 / 6, 1 / 2, 5 / 6, 5 / 6, 1 / 2, 1 / 6])                    # ranked among its own type


def test_usual_corrected_by_what_was_met():
    """Where made-up flights and pilots met bumps more often than the weather says, the usual chance goes up; over a sea without any it stays."""
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tools"))
    import usual as us
    rng, n = np.random.default_rng(3), 60000
    C = np.full((us.PARTS_YEAR, 2, len(us.KEEP), len(us.ROWS), len(us.COLS)), 10., "float32")
    C[:, 0] = 25
    q = {"t": 1672531200 + rng.random(n) * 365 * 86400, "lat": rng.uniform(30, 50, n), "lon": rng.uniform(-120, -70, n), "fl": rng.uniform(290, 400, n)}
    rough = np.abs(q["lon"] + 108) < 5                                                      # the mountains
    hit = rng.random(n) < np.where(rough, .2, .03)
    new = us.corrected(C, {**q, "rank": np.where(hit, 1., 0.)}, {**q, "said": np.where(hit, 2, 0)})
    at = lambda la, lo, fl: new[12, :, us.KEEP.index(fl), us.ROWS.tolist().index(la), us.COLS.tolist().index(lo)]
    assert at(40, -108, 340)[1] > 30 > 10 > at(40, -85, 340)[1], (at(40, -108, 340), at(40, -85, 340))
    assert (np.abs(at(-30, 80, 340) - (25, 10)) < 2.5).all() and (at(40, -108, 180) == (25, 10)).all()    # no witnesses; below FL240
    assert abs(us.place(new, q["t"], q["lat"], q["lon"], q["fl"]).mean() - 10) < 1 and (new[:, 0] >= new[:, 1]).all()


def test_usual_bumps():
    """How bumpy it usually is by place, height and time of year: made-up moments in, the page's files out; the page reads them the way they are written."""
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tools"))
    import usual as us
    root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
    want = us.moments()
    assert {t.hour for t in want} == {0, 6, 12, 18} and sorted(t for k in range(us.GROUPS) for t in us.moments(k)) == want and want[0].year == 2001 and want[-1].year == 2025
    t = np.array([x.timestamp() for x in want[::40]], "i8")
    # rougher east of 0 degrees, and only round the turn of the year
    p = np.zeros((len(t), 2, len(us.KEEP), len(us.ROWS), len(us.COLS)), "u1")
    d = us.year_share(t)
    p[(d < .1) | (d > .9), 1, :, :, 180:] = 40
    C = us.usual(t, p, parts=4)
    assert abs(us.year_share([datetime(2023, 7, 2, 12, tzinfo=timezone.utc).timestamp()])[0] - .5) < 1e-6
    assert C[0, 1, 0, 0, 300] > 5 * max(C[1, 1, 0, 0, 300], .1) and C[:, 1, :, :, :180].max() == 0 and C[:, 0].max() == 0
    at = us.place(C, np.array([t[0], t[0]]), np.array([10., 10.]), np.array([60., -60.]), np.array([350., 350.]), parts=4)
    assert abs(at[0] - C[0, 1, 0, 0, 300]) < .01 and at[1] == 0
    # the page's own idea of the files, and the files there are
    app = open(os.path.join(root, "site", "app.js"), encoding="utf-8").read()
    line = next(x for x in app.splitlines() if x.startswith("const USUAL ="))
    assert str(list(us.KEEP)) in line and f"step: {us.STEP_DEG}," in line and f"/ 365.25 * {us.PARTS_YEAR})" in app
    size = 2 * len(us.KEEP) * int(150 / us.STEP_DEG + 1) * int(360 / us.STEP_DEG)
    for k in range(us.PARTS_YEAR):
        v = np.frombuffer(gzip.decompress(open(os.path.join(root, "site", "usual", f"{k:02d}.gz"), "rb").read()), "u1").reshape(2, -1)
        assert v.size == size and v.max() <= 100 and v[0].mean() > v[1].mean() > 2, k


def test_back_test():
    """Old flights are read against the maps that were out at takeoff, scored on the open days only. Made-up flights and maps."""
    import learn_bumps as lb
    import back_test as bt
    ds = bt.days()
    assert len(ds) == 326 and len(bt.LOCKED) == 100 and ds[-1] < datetime(2024, 1, 24, tzinfo=timezone.utc) and sorted(" ".join(bt.jobs()).split()) == [x for d in ds if (x := f"{d:%Y%m%d}") not in bt.SHORT]
    assert [bt.said(x) for x in ("LGT-MOD CHOP", "MOD CHOP", "SMOOTH/LIGHT CHOP", "NEG", "None", "SEV", "")] == [1, 2, 1, 0, None, 3, None]
    day = datetime(2023, 7, 1, tzinfo=timezone.utc)
    got = bt.pilots(day, "VALID,REPORT,TURBULENCE,FL,LAT,LON\n202307011200,a,MOD,34000,40,-100\n202307011200,a,MOD,34000,40,-100\n202307011200,b,MOD,9000,40,-100\n202307011200,c,None,34000,40,-100\n202307011200,d,LGT,None,40,-100\n")
    assert got.tolist() == [[day.timestamp() + 43200, 40, -100, 340, 2]]
    # which run: never one that wasn't out at takeoff, never less than 6 h ahead
    at = lambda h: day + timedelta(hours=h)
    assert bt.run_for(at(15), at(12.5).timestamp()) == at(6) and bt.run_for(at(12), at(12.5).timestamp()) == at(6) and bt.run_for(at(15), at(10.9).timestamp()) == at(0)
    asked, shape = [], (len(bt.FLS), g.WAFS_SIZE[1], g.WAFS_SIZE[0])

    def maps(job):
        asked.append(job)
        a = np.zeros(shape, "float32"); a[bt.FLS.index(340)] = .3
        b = np.full(shape, .1, "float32"); b[:, :, :450] = .3
        return {"noaa": (a, a), "wtd": (b, b)}
    t = at(13).timestamp()
    out, age = bt.read(*(np.array(x, float) for x in ([t, t, t], [40, 40, 80], [-100, 100, 0], [340, 400, 340], [at(12).timestamp()] * 3)), maps=maps)
    assert sorted(asked) == [(at(6), 6), (at(6), 9)] and age[0] == 6 and np.isnan(out["noaa"][0, 2])
    assert np.allclose(out["noaa"][:, :2], [[.3, .12], [.3, 0]], atol=1e-3) and np.allclose(out["wtd"][:, :2], [[.3, .1], [.3, .1]], atol=1e-3)
    import accuracy as ac
    lv = list(g.WAFS_LEVELS); x, y = np.array([0, 0, 0, 0, .15, .3, 0, 0]), np.array([0, 0, 0, .2, .15, 0, 0, .2])
    for fl in (300, 315, 340):                                          # blended as the daily score does it
        k = max(i for i, q in enumerate(lv) if q <= fl); s = (fl - lv[k]) / (lv[k + 1] - lv[k])
        mine = sum(w * bt.between(x[q], y[q], .3) for q, w in ((k, 1 - s), (k + 1, s)))
        assert abs(mine - ac.shown(x, y, .3, fl)) < 1e-9
    # an aircraft's day: takeoff not heard, so it may have left long before
    bt.ar.load(numbers={})
    j = json.loads(bump_trace(150))
    one = bt.legs(json.dumps(j).encode())
    assert len(one) == 3 and not one[0][2] and one[0][1] == j["timestamp"] + j["trace"][0][0] - 6 * 3600 and one[0][1] < one[0][3][0] < j["timestamp"] + 86400
    # the score: NOAA's knows, WTD's doesn't
    rng = np.random.default_rng(5)
    with tempfile.TemporaryDirectory() as tmp:
        for k in (0, 1, 2, 5):                                          # days 5 to 9 are locked
            n = 6000
            rows = np.zeros(n, bt.ROW)
            rows["flight"], rows["t"] = np.arange(n) // 8, day.timestamp() + 43200
            rows["lat"], rows["lon"], rows["fl"], rows["type"], rows["rms"] = 40, np.where(np.arange(n) % 2, -100, 20), 340, 3, rng.random(n) * (9 if k == 5 else 1)
            pil = np.c_[np.full(400, day.timestamp() + 43200), np.full(400, 40), np.full(400, -100), np.full(400, 340), np.arange(400) % 3]
            old = bt.read

            def read(t, lat, lon, fl, off, m):
                bumpy = np.r_[rows["rms"] > np.quantile(rows["rms"], .97), pil[:, 4] >= 2]
                return {"noaa": np.array([np.where(bumpy, .3, .1)] * 2), "wtd": rng.random((2, len(t))) * .3}, np.full(len(t), 6.)
            bt.read = read
            try:
                bt.one_day(ds[k], tmp, rows, pil, maps=None)
            finally:
                bt.read = old
        r = bt.score(tmp)
        assert r["days"] == 3 and r["tracks"]["everywhere"]["noaa"]["order"] > .98 and abs(r["tracks"]["everywhere"]["wtd"]["order"] - .5) < .05
        assert r["pilots"]["North America"]["noaa"]["table"] == [399, 0, 0, 801] and "elsewhere" not in r["pilots"] and r["flights"]["all"] == 2250
        assert bt.score(tmp, True)["days"] == 1 and "locked" in bt.words(bt.score(tmp, True)) and r["by"]["Mar-May"][0] == 18000
    assert lb.agrees(np.array([0, 1]), np.array([.1, .2]), 1) == 1


def test_archive_on_new_years_eve():
    """31 December's flights are in the next year's list."""
    import tracks as tr
    asked, http = [], tr.http
    tr.http = lambda url, **k: asked.append(url) or ((200, json.dumps({"assets": [{"name": "x.tar.aa", "size": 5, "browser_download_url": url}]})) if "history_2027" in url else (404, ""))
    try:
        assert "globe_history_2027" in tr.archive_parts("2026.12.31")[0] and len(asked) == 4
        assert tr.archive_parts("2026.12.30") == [] and len(asked) == 6
    finally:
        tr.http = http


def test_bump_model_gate():
    """The learned maps are used only while they beat NOAA's, everywhere together and in no part of the world worse."""
    import learn_bumps as lb
    a = {r: [10000, 300, 3000, 150, 1000, 75] for r in lb.REGIONS}
    b = {r: [10000, 300, 3000, 180, 1000, 100] for r in lb.REGIONS}
    ok = {"noaa": [.7, .6], "learned": [.72, .61]}
    assert lb.better(a, b, ok) and not lb.better(a, a, ok) and not lb.better(b, a, ok)
    assert not lb.better(a, b) and not lb.better(a, b, {"noaa": [.7, .6], "learned": [.72, .6]})     # pilots have the last word
    assert abs(lb.agrees(np.array([0, 0, 1, 2]), np.array([0, .15, .15, .2]), 1) - 3.5 / 4) < 1e-9
    assert not lb.better(a, {**b, "East Asia": [10000, 300, 3000, 120, 1000, 75]}, ok)
    assert not lb.better(a, {**a, "everywhere": [10000, 300, 4000, 180, 2000, 105]}, ok)   # more found only by showing more
    get = g.http_get
    try:
        for ix in ({"better": False, "inputs": list(g.BUMP_ALL), "map": g.BUMP_MAP, "cuts": []}, {"better": True, "inputs": ["other"], "map": g.BUMP_MAP, "cuts": []}, {"better": True, "inputs": list(g.BUMP_ALL), "cuts": []}):
            g.http_get = lambda url, **k: json.dumps(ix).encode() if url.endswith("index.json") else gzip.compress(b"")
            assert g.bump_model("https://example.invalid") is None
        def gone(url, **k):
            raise OSError("gone")
        g.http_get = gone
        assert g.bump_model("https://example.invalid") is None                          # nothing published: NOAA's maps as they are
    finally:
        g.http_get = get


def test_accuracy_scores_what_was_shown():
    """A day is scored on the maps with the learned model from the day after it came into use, and on NOAA's own before that."""
    import accuracy as ac
    old = g.http_get, g.bump_model, g.fetch_wafs_levels, g.fetch_between, g.bump_levels
    day = lambda d: datetime(2026, 12, d, tzinfo=timezone.utc)
    try:
        ix = {"better": True, "since": "2026-12-30"}
        g.http_get, g.bump_model = lambda url, **k: json.dumps(ix).encode(), lambda site: "model"
        g.fetch_wafs_levels, g.fetch_between, g.bump_levels = lambda r, h: {140: 1, 340: 1}, lambda *a: ("est", "parts"), lambda e, *a: {340: 2, 363: 2}
        assert ac.Maps.shown_on(day(30)).fetch(0, 0) == {140: 1, 340: 1} and ac.Maps.shown_on(day(31)).fetch(0, 0) == {140: 1, 340: 2, 363: 2}
        ix["better"] = False
        assert ac.Maps.shown_on(day(31)).fetch(0, 0) == {140: 1, 340: 1}
        g.http_get = lambda url, **k: 1 / 0
        assert ac.Maps.shown_on(day(31)).fetch(0, 0) == {140: 1, 340: 1}
    finally:
        g.http_get, g.bump_model, g.fetch_wafs_levels, g.fetch_between, g.bump_levels = old


def test_bumps_learned_and_laid_on_the_maps():
    """Learned from made-up stretches that are bumpy where the wind shear is: the maps then show it there, as much of it as NOAA has."""
    try:
        import lightgbm  # noqa: F401
    except ImportError:
        return
    import numpy as np
    import learn_bumps as lb
    import learn_old as lo
    rng, n, days, i = np.random.default_rng(3), 3000, {}, g.BUMP_ALL.index("est")
    for d in range(1, 25):                                                              # synthetic
        X = rng.random((n, len(g.BUMP_ALL))).astype("float32")
        off = np.where(rng.random(n) < .1, .21, np.where(rng.random(n) < .3, .15, g.CALM)).astype("float32")
        X[:, 0] = off
        days[f"202601{d:02d}"] = {"type": np.zeros(n, "u1"), "rms": X[:, i] + .2 * rng.random(n), "lat": rng.integers(-10, 60, n), "lon": rng.integers(-130, 140, n), "X": X, "off": off,
                               "said": (X[:900, i] * 3).astype("i1"), "said_X": X[:900], "said_off": off[:900]}
    old, days = [{k: np.concatenate([days[d][k] for d in sorted(days)[part]]) for k in ("type", "rms", "X", "off", "said", "said_X")} for part in (slice(0, 12),)][0], {d: days[d] for d in sorted(days)[12:]}
    m = lo.teach(old["X"], lb.bumpiness(old["type"], old["rms"]), old["said_X"], old["said"], trees=40, least=200)
    a, b, p = lb.compare(days, m)
    assert lb.better(a, b, p) and p["reports"] == 12 * 900 and b["everywhere"][5] > 2 * a["everywhere"][5], (a, b, p)
    assert abs(b["everywhere"][4] / a["everywhere"][4] - 1) < .25                       # no more rough air than NOAA's
    mix, cuts = lb.fit(m.predict(old["X"], raw_score=True), old["off"])
    assert [c[0] for c in cuts] == [.15, .17, .19, .21] and cuts[0][1] < cuts[3][1] and mix["official"][0] == [.12, .15, .21]
    assert np.allclose(lo.drawn(np.array([0, .139, .14, .159, .2, .47])), [0, 0, .15, .15, .21, .47])       # old forecasts as the map pictures show them
    with tempfile.TemporaryDirectory() as tmp:
        assert lb.stale(tmp)                                                            # nothing there yet: test the model at once
    assert lb.model().num_feature() == len(g.BUMP_ALL)                                  # the one in the repository fits the inputs

    class Est:                                                                         # stands in for the model, which is slow on whole maps
        def predict(self, x, raw_score):
            return x[:, g.BUMP_ALL.index("est")]
    shape = (g.WAFS_SIZE[1], g.WAFS_SIZE[0]); edr = {fl: np.zeros(shape, "float32") for fl in g.WAFS_LEVELS}
    edr[340][100:140, 100:140] = .21
    est = {fl: np.full(shape, .1, "float32") for fl in g.LEVEL_HPA}
    parts = {fl: np.full((len(g.BETWEEN_PARTS), *shape), .5, "float32") for fl in est}
    est[340][300:340, 300:340] = 1.0
    assert abs(g.official_at(edr, 320)[120, 120] - (.21 + .12) / 2) < .01 and abs(g.official_at(edr, 340)[0, 0] - g.CALM) < 1e-6
    out = g.bump_levels(edr, est, parts, (Est(), [[.15, .5], [.21, .9]]))
    assert set(out) == set(g.BUMP_LEVELS) and out[340].shape == shape
    half = g.bump_levels(edr, est, parts, (Est(), [[.15, .5], [.21, .9]]), 2)[340]
    assert half.shape == shape and np.mean(half != out[340]) < .001
    assert out[340][320, 320] >= .2 and out[340][120, 120] < .2 and out[450][320, 320] < .2
    edr[340][100:110, 100:110], cuts = .47, [[.15, .5], [.51, .9]]                       # severe only where NOAA has it
    out = g.bump_levels(edr, est, parts, (Est(), cuts))[340]
    assert np.isclose(out[105, 105], .47) and np.isclose(out[320, 320], .43) and out[130, 130] < .2


def test_airport_labels():
    """The airport map names only where passengers go, and the city an airport serves, not its district."""
    import airport_info as ai
    import airport_layout as al
    say = lambda n, **k: al.name_of({"name": n, **k})
    for n in ("JETEX- IGA", "PS LAX", "Atlantic Aviation", "GA TERMINAL", "Gulf Helicopters", "Emiri Terminal", "Terminal A / Terminal B Bridge", "Terminal F Ticketing", "Terminal 514"):
        assert say(n) == "", n
    assert say("Terminl 8") == "Terminal 8" and say("- Domestic Terminal") == "Domestic Terminal" and say("El Prat Barcelona – T2A") == "T2A"
    assert say("Terminal 3 Copenhagen Airport") == "Terminal 3" and say("Terminal 3 (check-in)", ref="115") == "Terminal 3" and say("", ref="5") == "Terminal 5"
    assert say("Terminal -2") == say("Terminal #2") == say("Terminal No.2") == "Terminal 2" and say("TERMINAL DE PASSAGEIROS") == "Terminal de Passageiros"
    assert not any(map(say, ("CIP Terminal", "UN Terminal", "Gate C", "Ancien terminal"))) and say("Gates 5-8") == "Gates 5-8"
    assert all(al.FREIGHT.search(n) for n in ("None FDX", "None UPS", "Terminal Kargo", "Terminal de Frêt")) and not al.FREIGHT.search("Terminal 1")
    root = os.path.dirname(al.HERE) if al.HERE.endswith("tools") else al.HERE
    for f in glob.glob(os.path.join(root, "site", "layout", "*.gz")):
        for x in [t for j in json.loads(gzip.open(f).read()).values() for t in j["t"]]:
            assert not x[0] or al.PLACE.search(x[0]) or re.fullmatch("Terminal .+", x[0]), (f, x[0])
            assert not al.FREIGHT.search(x[0]) and not al.OTHERS.search(x[0]), (f, x[0])
    names = {a[0]: a[2] for a in json.load(open(os.path.join(root, "site", "airports.json"), encoding="utf-8"))["airports"]}
    assert names["IST"] == "Istanbul" and all(names[c] == n for c, n in ai.TOWN.items())


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
