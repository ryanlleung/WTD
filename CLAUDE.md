# WTD: notes for Claude

A Turbulence companion for flights. `gtg_route.py` cuts NOAA's GTG turbulence forecast (WAFS 0.25° grids from NOMADS) along a flight route. `site/` is a phone page that shows every altitude at once, with GPS position in flight. See README.md for usage.

## Where things stand (9 Dec 2026)

- PR #1 is merged to `main`: the script, page, workflow and offline tests.
- **It hasn't run against live NOAA data yet**, because it was written in a session with no network access. What has been verified:
  - The offline tests pass: `python tests/test_gtg_route.py`.
  - The page renders in headless Chrome at phone size, in light and dark mode, with a simulated GPS fix, using synthetic data.
- The user still needs to set **Settings → Pages → Source → GitHub Actions**. The repo is private, so Pages may need a paid plan. If it does, the options are making the repo public or hosting `site/` elsewhere.

## Next job

The first real workflow run is from about midday Fri 11 Dec, Sydney time. Flight: **CX138, SYD→HKG, Sat 12 Dec 2026, 22:20 AEDT (+11:00), about 9h**. These are already the workflow defaults.

If the run fails:

1. Read the "Show what NOAA's newest WAFS file contains" step (`python gtg_route.py --list`).
2. Check the WAFS file locations. `NOMADS_DIRS` tries the `gfs.YYYYMMDD/HH/atmos/` and `wafs.YYYYMMDD/...` directories. An Oct 2026 note elsewhere said some WAFS 0.25° products had left NOMADS, so the files may have moved.
3. Check the variable names. `--edr-var` defaults to `EDPARM|EDR|TURB` and `--cb-var` to `^CB`.
4. Check that byte-range downloads and the `.idx` → decoded-field matching line up. See `decode_fields`, which falls back to matching by level type.

Later flights the user may want forecasts for:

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
- Add a fallback for when NOAA's file isn't available: an Ellrod-index estimate from GFS winds.
