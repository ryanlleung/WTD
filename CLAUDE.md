# WTD: notes for Claude

A turbulence companion for flights. `gtg_route.py` reads the official WAFS turbulence forecast from NOAA's public map images along a flight route, and fills the gaps with a GTG-style estimate from NOAA's GFS forecast. `site/` is a phone page that shows every altitude at once, with GPS position in flight. See README.md for usage.

## Where things stand (9 Dec 2026)

- **The official WAFS grids are not public, but NOAA's pictures of them are.** The WAFS 0.25° hazard files left NOMADS in Jan 2024 (NWS SCN 23-111) and need a WIFS account, which is for aviation operators. The map images on aviationweather.gov/wafs are public: `/data/products/wafs/YYYYMMDD/HH/YYYYMMDD_HH_FNN_wafs_<product>_m.png`, 900×600 Web Mercator, F06–F48 every 3 h, products in `WAFS_LEVELS` plus `whole_cbhe`. `decode_wafs_png` turns the colours back into EDR (steps of 0.02 from 0.14) and fails on any colour off the scale. A new run's images appear over a few hours, the storm image last. This approach is borrowed from github.com/JuicyPasta/jetcalm-data.
- **The user wants Turbli's standard, and said an estimate alone is "less than useful".** So the official maps are the main source and the estimate only fills the gaps: EDR below 0.14 and times the maps don't cover (`blend_official`). Each run rescales the formula estimate to the official values (`fit_to_official`; `EST_TO_WAFS` is the fallback). `--estimate-only` skips the maps.
- **The route file stops where the official maps end (about 48 h), because the user said (9 Dec) they don't need anything predicted beyond two days: "just use what's available".** The page says when the flight is still too far ahead. `--beyond-official` turns the following back on.
- **Beyond the maps' two days the estimate can be learned in each run** (`learn_estimate`): boosted trees (scikit-learn, optional) from the GFS `PREDICTORS` to the official EDR over the route window, every fourth official time held back to set the scale (`quantile_map`) and score it. The output is smoothed 3×3 (`LEARN_SMOOTH`) because the route sampling takes a corridor maximum, which inflates a speckled field. It falls back to the formula if it scores no better or scikit-learn is missing. On 9 Dec, SYD–HKG, EDR 0.20+: finds 62%, right 59%, against the formula's 34% and 42%. Not tried yet: using the model inside the two days for the levels between the official ones, and training on more than one run.
- The default source is `--source gfs`: U, V and TMP on 125–500 hPa from `pgrb2.0p25` and `pgrb2b.0p25` (AWS first, NOMADS second), plus 700 hPa wind and terrain height. `cat_indices` works out three GTG indices (ellrod1, brown2, frontRi) for 150–475 hPa. They are averaged as scores (`INDEX_STATS`) and scaled to EDR (`CAT_FIT`). `mwt_edr` adds a mountain-wave term (`MWT_FIT`, `MWT_MIN`). The larger of the two is used. The storm strip is GFS convective cloud with tops above 400 hPa.
- The estimate's own scale was first fitted to NOAA's public GTG for the US (`dafs.YYYYMMDD/dafs.tHHz.gtg.3km.conus.fFFF.grib2` on NOMADS, two days kept, with CATEDR, MWTURB and EDPARM). `tools/fit_to_gtg.py` fits the scale to it and prints scores. `python gtg_route.py --calibrate` prints `INDEX_STATS` from near-global fields. Results of 9 Dec are in the README. When changing the method, rerun the tool and compare the scores.
- `tools/score_pireps.py` scores WTD and real GTG against US pilot reports from the aviationweather.gov data API (`/api/data/pirep`, needs a bbox). That API also has international SIGMETs (`/api/data/isigmet`), which are worldwide and open.
- Turbli can't be pulled: turbli.com answers scripts with a Cloudflare block and has no public API. github.com/anqixu/turbli_gps documents an internal endpoint of Turbli's map that returns its global 1° grid, but it only answers requests that pose as a browser. Don't use it or try to get round the block without the user asking Turbli first. SkyBriefing shows real WAFS data but only through its own private backend. Compare with these by hand on a phone.
- Indices tried and not used, because they added little against GTG: 1/Ri, DEF²/Ri, w²/Ri, |div|/Ri, |∇T|, Ellrod 2, NCSU1, horizontal shear, speed × deformation.
- **The page now has its own interface, because the user said (9 Dec) "I want an interface as well, don't just rely on GitHub Actions".** The workflow takes no inputs: every three hours it runs `--mirror`, which writes one grey PNG per official forecast time (8 levels and storm cover stacked, pixel = EDR × 100) and `index.json` to `data/wafs/`. NOAA's own images send no CORS header, so a browser can't read them directly; the mirror is same-origin. The page's **Find a flight** card takes a flight number (looked up at api.adsbdb.com, which allows browsers) or two airport codes (`site/airports.json`), reads the pixels along the route (`buildWorld`, `tileValue`) and hands the existing code a version 2 object. The GFS fill below 0.14 is not in this path.
- **Flown tracks come from the OpenSky Network, collected by the workflow** (`tools/tracks.py`, for the flights in `flights.txt`, written to `data/tracks/<FLIGHT>.json`; the page reads those in `recentTracks`). The first version fetched OpenSky from the browser; on the user's phone that gave "Failed to fetch", and opening the API link directly said historical flights weren't accessible, so it needs a login. The user made a free OpenSky API client and stored it as the repository secrets `OPENSKY_CLIENT_ID` and `OPENSKY_CLIENT_SECRET` (9 Dec). OpenSky resets connections from Claude's cloud machines, so the collector has never been run live from a session: read the workflow log of the "Collect recent flown paths" step to see how it went. That step has `continue-on-error`, so it can't block the deploy. adsb.lol's history could not be used (it blocks scripts; daily archives are several GB).
- **CX138's path is entered by hand** in `flights.txt` (`VIA` points), traced on 9 Dec from the user's Flightradar24 screenshot of the 8 Dec flight: the purple line was picked out by colour and placed using the two airport pins and the equator line. OpenSky sees too little of this route. The place boxes have a suggestion list (`suggest`, `autoComplete`; `HUBS` puts large airports first), which the user asked for.
- **Position without GPS** (`ifeFix`, `ifeSolve`): the user asked (9 Dec) for a fix from the distances to cities that the in-flight map shows. One distance is solved along the route; two or more by least squares, free of the route. The fix sets `S.takeoff` so the clock carries on from it.
- **Timing** (`timing`): the form takes scheduled departure and gate-to-gate time. Takeoff is schedule + 20 min and landing is arrival − 10 min, unless the flight's track file has `flown` ([[first seen, last seen]] from OpenSky, written by `tools/tracks.py`), in which case the medians of the recent days are used. The user also asked for live delay data; that is not done, because no free, keyless flight-status feed was found and the workflow only runs every three hours. A keyed service such as AeroDataBox is the next thing to try if they ask again.
- `site/sw.js` was once emptied by a one-line edit that opened the file for writing before reading it; `test_site_files_are_whole` guards against that. Read a file into a variable before rewriting it.
- The old route-file path still works from the command line: `--window-hours 48`, which writes a version 2 file: the whole route at every 3-hourly official forecast time. The page's **Your flight** card cuts any flight out of it (either direction, any departure, duration and cruise level) in `buildFlight`. Without `--window-hours` the script writes the old version 1 file for one flight, which the page still loads.
- Airports and their time zones are in `AIRPORTS` in the script. The page gets the time zone from the file.
- `--source wafs` is the original GTG code. It has never run against real files.
- The GFS path ran against live data on 9 Dec for CX138 (run 8 Dec 18Z), from a Claude Code cloud session.
- The user has turned on Pages (Source: GitHub Actions).

## Flights

- **CX138, SYD→HKG, Sat 12 Dec 2026, 22:20 AEDT (+11:00), about 9h.** This is the flight the page starts on (workflow defaults). It only shows from a run on or after Fri 11 Dec; re-run on the day for a fresher forecast.
- HK Express **UO814**, HKG→KMQ, Tue 15 Dec, 09:30 +08:00, about 3h35.
- Komatsu→HKG, Sat 19 Dec, 14:50 +09:00, about 4h15. The flight number isn't confirmed.

## Conventions

- Run `python tests/test_gtg_route.py` after changing the script. The tests need no network, no eccodes, no pillow and no scikit-learn (the model test is skipped without it).
- Preview the page by serving `site/` with `python -m http.server`. It needs a `data/latest.json`.
- Label any synthetic data as synthetic, and never commit it. `_site/` and `latest.json` are gitignored.
- The page is plain HTML and JS with no build step and no external libraries. The coastlines are fetched once from jsdelivr and cached. The page's script sits inside a block, so its functions aren't reachable from the browser console or `page.evaluate`. GPS needs https, which GitHub Pages provides.
- The user is on Android and uses Chrome. Locally they use Miniforge/conda and VS Code.

## Ideas not done yet

- Follow the filed route instead of the great circle.
- Adjust for aircraft weight or wing loading, as Turbli does.
- Overlay current SIGMETs and pilot reports from the public aviationweather.gov data API.
- Score the estimate against GTG on more days and seasons, and against pilot reports.
- Give the mountain-wave term a height dependence, as GTG does.
- Convective turbulence near storms (GTG's newest versions include it).
