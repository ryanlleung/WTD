# WTD: flight turbulence companion

A turbulence estimate along your flight, with every altitude on one chart and your GPS position in flight, without clicking through altitudes or screenshotting before you board.

- **`gtg_route.py`** downloads the wind and convective-cloud records from NOAA's newest GFS 0.25° forecast. It works out the Ellrod index (wind shear times deformation, a standard clear-air turbulence measure) on each pressure level and scales it to eddy dissipation rate (EDR). It then samples that along the great-circle route for every flight level and forecast hour, and writes a small JSON file.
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

1. Go to **Actions → Turbulence forecast → Run workflow**. Fill in the flight, the from and to airports, the departure time with its time zone and the flight time. It takes about 2 minutes.
2. Open `https://ryanlleung.github.io/wtd/` in Chrome on your phone, tap **Start GPS** and allow location access.
3. Keep that tab open, or use Chrome's menu → **Add to home screen**. Run the workflow again closer to departure for a fresher forecast, then tap **Check for new forecast**.

In the air:

- Airplane mode leaves GPS on. The page uses your position to find where you are along the route, and GPS altitude for your flight level when the phone reports it.
- Without a GPS fix, it goes by time since takeoff. Tap **Took off now** when the wheels leave the ground.

## Running it on a laptop instead

```bash
conda create -n wtd -c conda-forge python=3.12 numpy eccodes
conda activate wtd
python gtg_route.py --from SYD --to HKG --dep 2026-12-12T22:20+11:00 \
    --duration 9h --flight CX138 --out latest.json
```

Copy `latest.json` to your phone and load it with **Choose file** on the page. The page also accepts the `forecast` zip that each workflow run attaches.

Run `python tests/test_gtg_route.py` for the offline tests.

## What the numbers mean

- **The turbulence is an estimate, not NOAA's GTG forecast.** NOAA moved the GTG grids (the WAFS hazard files) off its public server in 2024. They now need a WIFS account, which is only for aviation operators. The estimate uses one of the indices GTG combines, scaled the way GTG scales it. It finds jet-stream and wind-shear turbulence. It doesn't see mountain waves or the bumps inside and around storms, so read the storm strip as well.
- **The storm strip** shows where GFS forecasts deep convective cloud (tops above about FL240) near the track.
- **Categories** are by EDR: light from 0.10, moderate from 0.20 and severe from 0.45. Change them with `--thresholds`. EDR is the same for any aircraft, and large jets such as the 777 and A350 usually feel less than the category suggests.
- **Each value** is the highest within 40 km of the track (`--corridor-km`), blended between forecast hours.
- **The planned profile** assumes a 25-minute climb to `--cruise-fl` and a 30-minute descent.
- **Differences from Turbli:** Turbli uses the GTG forecast, follows the route the pilots filed and adjusts for each aircraft's wing loading. WTD uses its own estimate, the great-circle route and the raw EDR.

## Status

First run against live NOAA data: 9 Dec 2026, for CX138 on 12 Dec. `--source wafs` keeps the original GTG code for anyone with access to the WAFS files. It has never run against real files.
