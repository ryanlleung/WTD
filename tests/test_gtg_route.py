"""Offline tests for gtg_route.py (no network, no eccodes needed).

Run:  python -m pytest tests   or   python tests/test_gtg_route.py
"""
import json
import math
import os
import tempfile
import sys
from datetime import datetime, timedelta, timezone

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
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


def test_track_list_and_paths():
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tools"))
    import tracks as tr
    r = tr.parse_list("UO814 HKG KMQ NEXT 2026-12-15T01:50/04:55\n")[0]
    assert r[:4] == ("UO814", "HKG", "KMQ", None)   # NEXT is for the route report, not a callsign
    assert tr.parse_list("# note\ncx138 syd hkg\nUO814 HKG KMQ hke814  # callsign given\nbad line\n") == \
        [("CX138", "SYD", "HKG", None, [], [], None), ("UO814", "HKG", "KMQ", "HKE814", [], [], None)]
    assert tr.parse_list("cx138 syd hkg via -23.5,140.25 -12.4,130.9 junk 99,999") == \
        [("CX138", "SYD", "HKG", None, [[-23.5, 140.25], [-12.4, 130.9]], [], None)]
    assert tr.parse_list("cx138 syd hkg cpa138 flown 2026-12-08T23:36/08:13 levels 340@0.37 320@0 junk via -23.5,140.2") == \
        [("CX138", "SYD", "HKG", "CPA138", [[-23.5, 140.2]], [[0.0, 320], [0.37, 340]], [1796772960, 1796803980])]
    rows = [{"icao24": "a", "callsign": "CPA138  ", "firstSeen": 100, "estArrivalAirport": "VHHH"},
            {"icao24": "b", "callsign": "CPA138", "firstSeen": 200, "estArrivalAirport": None},
            {"icao24": "c", "callsign": "CPA138", "firstSeen": 300, "estArrivalAirport": "YMML"},
            {"icao24": "d", "callsign": "QFA127", "firstSeen": 400, "estArrivalAirport": "VHHH"}]
    assert [f["icao24"] for f in tr.pick_flights(rows, "CPA138", "VHHH")] == ["b", "a"]
    assert [f["icao24"] for f in tr.pair_flights(rows, "VHHH")] == ["d", "a"]   # any flight seen arriving, for a number that didn't fly
    seen = [dict(r, lastSeen=r["firstSeen"] + 50) for r in rows[:2]]
    assert tr.flown_times(seen, "VHHH") == [[200, None], [100, 150]]   # landing time only when seen arriving
    path = [[0, -33.9, 151.2, 0, 0, True], [1, -33.8, 151.2, 900, 0, False], [2, -33.79, 151.2, 1000, 0, False],
            [3, None, None, 0, 0, False], [4, -33.0, 151.0, 9000, 0, False]]
    assert tr.thin_path(path) == [[-33.8, 151.2], [-33.0, 151.0]]      # on the ground, too close and empty rows dropped
    assert abs(tr.km([-33.95, 151.18], [22.31, 113.92]) - 7394) < 15


def test_add_flight():
    """A looked-up flight goes into flights.txt once, hand lines stay, and only the newest auto lines are kept."""
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tools"))
    import add_flight as af, tracks as tr
    codes = {"HKG", "LHR", "SYD", "KMQ"}
    base = "# list\nCX138 SYD HKG VIA -23.5,140.2\n"
    t, what = af.add(base, "cx 235", "hkg", "LHR", codes, today="2026-12-19")
    assert what == "added" and t.startswith(base) and t.endswith("CX235 HKG LHR  # looked up on the page 2026-12-19 # auto\n")
    assert tr.parse_list(t)[-1][:3] == ("CX235", "HKG", "LHR")
    assert af.add(t, "CX235", "HKG", "LHR", codes) == (t, "listed")
    assert af.add(t, "CX235", "HKG", "SYD", codes)[1].startswith("bad")      # one file per number
    assert af.add(t, "CX138", "SYD", "HKG", codes)[1] == "listed"
    t2, _ = af.add(base, "CX235", "HKG", "LHR", codes, callsign="cpa235")
    assert tr.parse_list(t2)[-1][:4] == ("CX235", "HKG", "LHR", "CPA235")
    assert tr.parse_list(af.add(base, "CX235", "HKG", "LHR", codes, callsign="x;y")[0])[-1][3] is None
    for bad in [("X", "HKG", "LHR"), ("CX235", "HKG", "XXX"), ("CX235", "HKG", "HKG"), ("CX2;rm", "HKG", "LHR")]:
        assert af.add(t, *bad, codes) == (t, af.add(t, *bad, codes)[1]) and af.add(t, *bad, codes)[1].startswith("bad")
    for i in range(af.AUTO_KEEP + 5):
        t, _ = af.add(t, f"ZZ{i}", "HKG", "KMQ", codes)
    names = [r[0] for r in tr.parse_list(t)]
    assert names[0] == "CX138" and len(names) == 1 + af.AUTO_KEEP and names[-1] == f"ZZ{af.AUTO_KEEP + 4}" and "CX235" not in names


def test_archive_tracks():
    """The adsb.lol archive reader, on a small made-up archive built here in memory."""
    import gzip, io, json as js, tarfile
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tools"))
    import tracks as tr
    first = 1796729400                     # a made-up flight: 6 h, north along 150E, FL320 then FL340
    rows = [[-3600.0, -34.0, 150.0, "ground", 0]] + \
           [[k * 60.0, -34.0 + k * 0.12, 150.0, min(32000 + (2000 if k > 180 else 0), k * 2000, (360 - k) * 2000), 450] for k in range(1, 360)] + \
           [[9 * 3600.0, 9.0, 150.0, 30000, 450]]          # the aircraft's next flight, hours later
    trace = {"icao": "780abc", "r": "B-KPI", "t": "B77W", "timestamp": float(first), "trace": rows}
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as tar:
        for name, body in (("./traces/bc/trace_full_780abc.json", gzip.compress(js.dumps(trace).encode())),
                           ("./traces/ff/trace_full_ffffff.json", js.dumps({"timestamp": 0, "trace": []}).encode())):
            info = tarfile.TarInfo(name); info.size = len(body); tar.addfile(info, io.BytesIO(body))
    whole = buf.getvalue()

    class Parts(tr.Chain):                 # the same reader, fed from memory in two parts
        def __init__(self, urls, deadline):
            super().__init__(urls, deadline)
            self.urls = [io.BytesIO(whole[:700]), io.BytesIO(whole[700:])]

        def readinto(self, b):
            while self.urls:
                n = self.urls[0].readinto(b)
                if n:
                    return n
                self.urls.pop(0)
            return 0
    real = (tr.Chain, tr.archive_parts)
    tr.Chain, tr.archive_parts = Parts, lambda day: ["x"]
    try:
        got = tr.read_archive("2026.12.08", {"780ABC"}, 1e12)
    finally:
        tr.Chain, tr.archive_parts = real
    assert list(got) == ["780abc"] and len(got["780abc"]) == len(rows)
    pts, prof = tr.cut_trace(got["780abc"], first, first + 6 * 3600)
    assert pts[0][0] < -33 and 8.5 < pts[-1][0] < 9.3 and len(pts) > 100       # this flight only, in the air
    assert prof[0][0] == 0 and max(f for _, f in prof) == 340 and any(f == 320 for _, f in prof)
    pts2, _ = tr.cut_trace(got["780abc"], first, None)                          # no landing time: stops at the long gap
    assert pts2 == pts
    files = {"XX1": {"tracks": [{"day": None, "hand": True, "pts": [[0, 0]]}, {"day": first * 1000, "pts": [[1, 1]]}],
                     "seen": [{"icao24": "780abc", "first": first, "last": first + 6 * 3600}]}}
    tr.add_archive(files, now=first + 2 * 86400, reader=lambda day, wanted, deadline: got)
    kinds = [(t.get("hand"), t.get("src")) for t in files["XX1"]["tracks"]]
    assert kinds == [(True, None), (None, "adsb.lol")]                          # replaces OpenSky's path of that day
    assert files["XX1"]["tracks"][1]["ac"] == "B77W B-KPI"
    tr.add_archive(files, now=first + 2 * 86400, reader=lambda *a: 1 / 0)       # nothing left to fetch


def test_avoidance_score():
    """A path that swings round a made-up rough patch scores better than the straight line."""
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tools"))
    import avoid as av
    rough = lambda lat, lon, fl, t: 0.25 if abs(lat) < 2 and 9 < lon < 21 and fl >= 330 else 0.0
    files = {"XX1": {"from": "AAA", "to": "BBB", "levels": [[0, 350]], "seen": [],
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
    codes = aw.wanted("# note\ncx138 syd hkg levels 320@0 via 1,2\nUO814 HKG KMQ\n", page)
    assert codes[:3] == ["SYD", "HKG", "KMQ"] and "LHR" in codes and len(codes) == len(set(codes))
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
    import re
    v = re.search(r"const V = (\d+)", sw).group(1)                  # the page and its code always come as a pair
    assert f'src="app.js?v={v}"' in page, "index.html must load app.js?v=" + v + ", the version sw.js keeps"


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



def test_watch_runs():
    """The watcher asks for a refresh only when NOAA's newest complete run is newer than the site's."""
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tools"))
    import watch_runs as w
    from datetime import datetime, timezone
    w.exists = lambda url: "20300115_00_F48_" in url   # synthetic: only the 00Z run's last storm image is out
    now = datetime(2030, 1, 15, 7, 30, tzinfo=timezone.utc)
    assert w.newest_complete(now) == datetime(2030, 1, 15, 0, tzinfo=timezone.utc)
    w.newest_complete = lambda now: datetime(2030, 1, 15, 0, tzinfo=timezone.utc)
    w.site_run = lambda site: datetime(2030, 1, 14, 18, tzinfo=timezone.utc)
    assert w.behind("x")[0] is True
    w.site_run = lambda site: datetime(2030, 1, 15, 0, tzinfo=timezone.utc)
    assert w.behind("x")[0] is False

if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
