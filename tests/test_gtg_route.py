"""Offline tests for gtg_route.py (no network, no eccodes needed).

Run:  python -m pytest tests   or   python tests/test_gtg_route.py
"""
import math
import os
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


def test_parsers():
    assert g.parse_duration("9h") == 540
    assert g.parse_duration("9h05") == 545
    assert g.parse_duration("9:05") == 545
    assert g.parse_duration("545m") == 545
    t = g.parse_time("2026-12-12T22:20+11:00")
    assert t == datetime(2026, 12, 12, 11, 20, tzinfo=timezone.utc)
    assert g.parse_place("syd")["code"] == "SYD"
    assert g.parse_place("1.5,103.9")["lat"] == 1.5


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
