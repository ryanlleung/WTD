# WTD: notes for Claude

A turbulence companion for flights. `gtg_route.py` estimates turbulence along a flight route from NOAA's GFS winds (Ellrod index scaled to EDR). `site/` is a phone page that shows every altitude at once, with GPS position in flight. See README.md for usage.

## Where things stand (9 Dec 2026)

- **NOAA's GTG grids are not public any more.** The WAFS 0.25° hazard files left NOMADS in Jan 2024 (NWS SCN 23-111) and aren't in the AWS GFS bucket. They are only on WIFS (aviationweather.gov/wifs), which approves aviation operators, not passengers. Don't spend time looking for them again.
- The default source is now `--source gfs`: winds from `pgrb2.0p25` and `pgrb2b.0p25` (AWS first, NOMADS second), Ellrod TI1 on 150–475 hPa, scaled to EDR with `TI_LN_MEAN` and `TI_LN_SD`. `python gtg_route.py --calibrate` prints those two numbers from near-global fields. The storm strip is GFS convective cloud with tops above 400 hPa.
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
- Add more GTG-style indices to the estimate (Richardson number, Ellrod-Knox divergence term) and average them.
- Check the estimate's scale against pilot reports.
