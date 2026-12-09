# WTD: notes for Claude

A turbulence companion for flights. `gtg_route.py` builds a GTG-style turbulence estimate along a flight route from NOAA's GFS forecast. `site/` is a phone page that shows every altitude at once, with GPS position in flight. See README.md for usage.

## Where things stand (9 Dec 2026)

- **NOAA's GTG grids are not public any more.** The WAFS 0.25° hazard files left NOMADS in Jan 2024 (NWS SCN 23-111) and aren't in the AWS GFS bucket. They are only on WIFS (aviationweather.gov/wifs), which approves aviation operators, not passengers. Don't spend time looking for them again.
- The default source is `--source gfs`: U, V and TMP on 125–500 hPa from `pgrb2.0p25` and `pgrb2b.0p25` (AWS first, NOMADS second), plus 700 hPa wind and terrain height. `cat_indices` works out three GTG indices (ellrod1, brown2, frontRi) for 150–475 hPa. They are averaged as scores (`INDEX_STATS`) and scaled to EDR (`CAT_FIT`). `mwt_edr` adds a mountain-wave term (`MWT_FIT`, `MWT_MIN`). The larger of the two is used. The storm strip is GFS convective cloud with tops above 400 hPa.
- **The user wants it to match Turbli's standard.** Turbli uses the official GTG. The stand-in for that is NOAA's public GTG for the US (`dafs.YYYYMMDD/dafs.tHHz.gtg.3km.conus.fFFF.grib2` on NOMADS, two days kept, with CATEDR, MWTURB and EDPARM). `tools/fit_to_gtg.py` fits the scale to it and prints scores. `python gtg_route.py --calibrate` prints `INDEX_STATS` from near-global fields. Results of 9 Dec are in the README. When changing the method, rerun the tool and compare the scores.
- `tools/score_pireps.py` scores WTD and real GTG against US pilot reports from the aviationweather.gov data API (`/api/data/pirep`, needs a bbox). That API also has international SIGMETs (`/api/data/isigmet`), which are worldwide and open.
- Turbli can't be pulled: turbli.com answers scripts with a Cloudflare block and has no public API. Don't try to get round it. SkyBriefing shows real WAFS data but only through its own private backend. Compare with these by hand on a phone.
- Indices tried and not used, because they added little against GTG: 1/Ri, DEF²/Ri, w²/Ri, |div|/Ri, |∇T|, Ellrod 2, NCSU1, horizontal shear, speed × deformation.
- The workflow runs `--window-hours 96`, which writes a version 2 file: the whole route at every 3-hourly forecast time. The page's **Your flight** card cuts any flight out of it (either direction, any departure, duration and cruise level) in `buildFlight`. Without `--window-hours` the script writes the old version 1 file for one flight, which the page still loads.
- Airports and their time zones are in `AIRPORTS` in the script. The page gets the time zone from the file.
- `--source wafs` is the original GTG code. It has never run against real files.
- The GFS path ran against live data on 9 Dec for CX138 (run 8 Dec 18Z), from a Claude Code cloud session.
- The user has turned on Pages (Source: GitHub Actions).

## Flights

- **CX138, SYD→HKG, Sat 12 Dec 2026, 22:20 AEDT (+11:00), about 9h.** This is the flight the page starts on (workflow defaults). Re-run on the day for a fresher forecast.
- HK Express **UO814**, HKG→KMQ, Tue 15 Dec, 09:30 +08:00, about 3h35.
- Komatsu→HKG, Sat 19 Dec, 14:50 +09:00, about 4h15. The flight number isn't confirmed.

## Conventions

- Run `python tests/test_gtg_route.py` after changing the script. The tests need no network and no eccodes.
- Preview the page by serving `site/` with `python -m http.server`. It needs a `data/latest.json`.
- Label any synthetic data as synthetic, and never commit it. `_site/` and `latest.json` are gitignored.
- The page is plain HTML and JS with no build step and no external libraries. The coastlines are fetched once from jsdelivr and cached. GPS needs https, which GitHub Pages provides.
- The user is on Android and uses Chrome. Locally they use Miniforge/conda and VS Code.

## Ideas not done yet

- Follow the filed route instead of the great circle.
- Adjust for aircraft weight or wing loading, as Turbli does.
- Overlay current SIGMETs and pilot reports from the public aviationweather.gov data API.
- Score the estimate against GTG on more days and seasons, and against pilot reports.
- Give the mountain-wave term a height dependence, as GTG does.
- Convective turbulence near storms (GTG's newest versions include it).
