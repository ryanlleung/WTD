# WTD: flight turbulence companion

A turbulence estimate along your flight, with every altitude on one chart and your GPS position in flight, without clicking through altitudes or screenshotting before you board.

- **`gtg_route.py`** rebuilds a GTG-style turbulence forecast from NOAA's newest GFS 0.25° forecast. GTG is the method behind the official aviation turbulence forecast that Turbli uses. The script downloads the wind, temperature, terrain and convective-cloud records, works out three clear-air turbulence indices and a mountain-wave term on each pressure level, and scales them to eddy dissipation rate (EDR) so they match NOAA's real GTG. It then samples that along the great-circle route for every flight level and every forecast time in the next four days, and writes a small JSON file.
- **`site/`** is the phone page. It shows:
  - turbulence by flight time and altitude for the whole flight
  - the route map
  - your position from GPS, which works in airplane mode
  - what's coming in the next hour
  - the rough patches at your altitude

  It keeps working offline once it has been opened online.
- **`.github/workflows/forecast.yml`** runs the script on GitHub's servers and publishes the page with the forecast to GitHub Pages. You can start it from your phone.

## One-time setup

1. Go to **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
2. GitHub Pages on a private repository needs a paid plan. On the free plan you have two choices:
   - Make the repository public. Anyone with the link could then see the flight number and date.
   - Host the page somewhere else and load the forecast file by hand (see below).

## Before a flight

The GFS forecast reaches 16 days ahead, but it's only worth trusting within about two days of departure. Run it again on the day.

1. Go to **Actions → Turbulence forecast → Run workflow**. The defaults cover every flight between Sydney and Hong Kong, in either direction, for the next 96 hours. Change the two airports for another route. It takes about 3 minutes.
2. Open `https://ryanlleung.github.io/wtd/` in Chrome on your phone. Under **Your flight**, pick the direction and enter the scheduled departure (in the departure airport's time), the flight time and the cruise level. The page remembers them. You can switch to another flight on the same route at any time, with no new run.
3. Tap **Start GPS** and allow location access.
4. Keep that tab open, or use Chrome's menu → **Add to home screen**. Run the workflow again closer to departure for a fresher forecast, then tap **Check for new forecast**.

In the air:

- Airplane mode leaves GPS on. The page uses your position to find where you are along the route, and GPS altitude for your flight level when the phone reports it.
- Without a GPS fix, it goes by time since takeoff. Tap **Took off now** when the wheels leave the ground.

## Running it on a laptop instead

```bash
conda create -n wtd -c conda-forge python=3.12 numpy eccodes
conda activate wtd
python gtg_route.py --from SYD --to HKG --window-hours 96 --out latest.json
```

Leave out `--window-hours` and give `--dep`, `--duration` and `--flight` to write a smaller file for one flight only.

Copy `latest.json` to your phone and load it with **Choose file** on the page. The page also accepts the `forecast` zip that each workflow run attaches.

Run `python tests/test_gtg_route.py` for the offline tests. `python gtg_route.py --calibrate` and `python tools/fit_to_gtg.py` redo the scaling against current data.

## What the numbers mean

- **The turbulence is a GTG-style estimate, not the official GTG forecast.** NOAA moved the worldwide GTG grids (the WAFS hazard files) off its public server in 2024. They now need a WIFS account, which is only for aviation operators. WTD follows the published GTG recipe with the inputs that are public: three of GTG's clear-air indices (Ellrod, Brown and frontogenesis over Richardson number) averaged on a common scale, plus a mountain-wave term (rough terrain under strong 700 hPa wind), taking the larger.
- **It is scaled and scored against real GTG.** NOAA still publishes GTG for the US. `tools/fit_to_gtg.py` fits the scale there and scores the result on times it wasn't fitted to. On 8–9 Dec 2026, over 950,000 grid points at FL240–FL440:
  - The estimate called light, moderate and severe as often as GTG did (light or worse: 31% against GTG's 29%; moderate or worse: 2.1% against 2.1%).
  - It gave the same category as GTG at 78% of points, and its EDR was within 0.02 of GTG's at half of them.
  - It ranks rough against smooth air well (0.91 on a scale where 0.5 is chance and 1 is perfect, for GTG's moderate-or-worse areas).
  - It is weakest on exactly where the small moderate patches sit: it had moderate at 27% of the grid points where GTG did. Treat a moderate patch as "rough air in this area", not as an exact position.
  - That check covers two winter days over the US. It says nothing direct about the tropics.
- **It is also scored against pilot reports**, next to real GTG, by `tools/score_pireps.py`. On 184 reports over the US on 9 Dec 2026 (00:21–04:24 UTC, FL200–FL440), the two were about equal at telling moderate-or-worse reports from the rest: WTD 0.65 and GTG 0.66, where 0.5 is chance and 1 is perfect. GTG gave higher values at the rough reports (EDR 0.15 or more at 36% of them, against WTD's 24%). One evening is a small sample.
- **It doesn't see the bumps inside and around storms**, so read the storm strip as well.
- **The storm strip** shows where GFS forecasts deep convective cloud (tops above about FL240) near the track.
- **Categories** are by EDR: light from 0.10, moderate from 0.20 and severe from 0.45. Change them with `--thresholds`. EDR is the same for any aircraft, and large jets such as the 777 and A350 usually feel less than the category suggests.
- **Each value** is the highest within 40 km of the track (`--corridor-km`), blended between forecast hours.
- **The planned profile** assumes a 25-minute climb to `--cruise-fl` and a 30-minute descent.
- **Differences from Turbli:** Turbli uses the official GTG forecast, follows the route the pilots filed and adjusts for each aircraft's wing loading. WTD uses its GTG-style estimate, the great-circle route and the raw EDR.

## Status

First run against live NOAA data: 9 Dec 2026, for CX138 on 12 Dec. `--source wafs` keeps the original GTG code for anyone with access to the WAFS files. It has never run against real files.
