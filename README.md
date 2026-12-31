# WTD: flight turbulence companion

The official turbulence forecast along your flight, with every altitude on one chart and your GPS position in flight, without clicking through altitudes or screenshotting before you board.

- **`gtg_route.py`** reads the official WAFS turbulence forecast, the one NOAA and the UK Met Office make for airlines and the one Turbli uses, from the public map images on [aviationweather.gov/wafs](https://aviationweather.gov/wafs/). The forecast stops where those images end, about two days ahead. Below the lightest value the images show (EDR 0.14) it fills in with its own estimate from NOAA's GFS forecast, which never counts as more than smooth. It samples the result along the great-circle route for every flight level and every official forecast time, and writes a small JSON file.
- **`site/`** is the phone page: one screen, nothing to scroll. It shows:
  - turbulence by flight time and altitude for the whole flight (**Profile**)
  - the same turbulence on a map, a globe or in 3D, at the time and altitude of the two sliders
  - your position from GPS, which works in airplane mode
  - what it is now, for how long, and what comes next

  It keeps working offline once it has been opened online.
- **`.github/workflows/`** keeps the site fresh on GitHub's servers, with nothing to press. `watch.yml` notices when NOAA has a new run (four times a day), `forecast.yml` copies the maps, warnings, reports and airport weather to the site (about 3 minutes), `routes.yml` reads the routes every airline flew the day before, `track.yml` keeps those of the flights you follow, and `tests.yml` checks every pull request.

## One-time setup

1. Go to **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
2. Go to **Actions → Turbulence forecast → Run workflow** once, to publish the page straight away. After that it refreshes itself.
3. Optional, to follow flights for longer than a week: save a long random text as the repository secret `FLIGHTS_KEY`. It locks the list of flights.
4. Optional, for one-tap updates and past routes of new flights: a fine-grained GitHub token for this repository only (Actions: read and write), saved on the phone under **Setup → GitHub token**.

### Its own address

The site can be published on [Cloudflare](https://dash.cloudflare.com/sign-up) as well (`host/`), on its free plan: no limit on downloads, any use allowed, an address of its own, and a clock that asks for each new forecast on time. Until the secrets below exist nothing changes.

1. In Cloudflare, buy a domain (**Domain registration**), or bring one.
2. Make an API token there from the template **Edit Cloudflare Workers**. Save it in this repository under **Settings → Secrets and variables → Actions** as `CLOUDFLARE_API_TOKEN`, and the account's ID as `CLOUDFLARE_ACCOUNT_ID`.
3. Add a fine-grained GitHub token (this repository only, Actions: read and write) as the secret `WATCH_TOKEN`. Cloudflare then asks for refreshes.
4. Under **Variables**, set `WTD_HOME` to the address, such as `https://example.com`. The github.io page then offers to move, and takes the saved flights along.

## Before a flight

The official forecast reaches about two days ahead, so open the page within two days of departure.

1. Open `https://ryanlleung.github.io/WTD/` in Chrome on your phone.
2. Tap the route at the top. Tap the two airports to choose them, then your flight (**Any flight** if it is not there), or type the flight number at the bottom. The flight lists (from [Virtual Radar Server](https://github.com/vradarserver/standing-data), and what flew in the last week) are sometimes out of date.
3. Under **This flight**, enter the scheduled departure (in the departure airport's time), the flight time and the cruise level. The page remembers your flights under **Recent**.
4. Optional: tick **Follow past routes**. The map then shows the flight's recent tracks, the forecast is read along the fullest one instead of the shortest path, and the page says how the forecast differs between the routes. Most airline flights of the last week are there at once (`tools/all_routes.py`, from adsb.lol's daily archive, under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/)). They are built from volunteers' receivers on the ground, so long ocean flights and much of India are mostly missing. In flight, a GPS or seat-back fix more than 40 km off the planned route makes the page read the saved forecast again along a route through where you are.
5. Tap the position button at the top right, then **GPS**, and allow location access. **Setup** has the buttons to add the page to the home screen and to save the forecast for offline. Open it once more shortly before boarding so the newest forecast is saved for the flight.

In the air:

- Airplane mode leaves GPS on. The page uses your position to find where you are along the route, and GPS altitude for your flight level when the phone reports it. Without GPS, **Position → From cabin pressure** takes a cabin pressure typed in from a barometer app and gives a rough altitude (±2,000 to 4,000 ft, cruise only).
- **No GPS fix?** Under **Position → Distances to cities**, type the distance the in-flight map shows to one, two or three cities (city name or airport code). One distance places you along the planned route. Two or more also show how far off it you are. The page then sets its clock from that fix, so the position keeps moving.
- Without either, it goes by the clock. Tap **Position → Took off** when the wheels leave the ground.

How it times the flight:

- You enter the scheduled departure and the gate-to-gate time. The page assumes takeoff 20 minutes after the scheduled departure and landing 10 minutes before the scheduled arrival.
- For flights with past routes, it uses what adsb.lol recorded on recent days instead: how long after the scheduled time the flight was first seen, and how long it was in the air. **Timing and levels** in the Flight sheet says which it is using.
- It does not have today's live delay. Free flight-status feeds need a key, and you are offline once on board; **Took off now**, GPS or a seat-back map fix correct the clock in the air.

## Running it on a laptop instead

```bash
conda create -n wtd -c conda-forge python=3.12 numpy eccodes pillow scikit-learn
conda activate wtd
python gtg_route.py --from LHR --to SIN --window-hours 48 --out latest.json
```

Leave out `--window-hours` and give `--dep`, `--duration` and `--flight` to write a smaller file for one flight only.

Copy `latest.json` to your phone and load it under **Setup → Load a file**. This route also gives the GFS-based fill below EDR 0.14 and, with `--beyond-official`, the estimate past two days; the page's own flight finder shows the official maps only.

The takeoff and landing routes in `site/flown/` are derived from [adsb.lol](https://www.adsb.lol/)'s daily archive (`tools/flown_routes.py`) and, like it, are under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/). They are for looking at, not for flying.

The roads, rivers, lakes, towns, peaks and islands in `site/places/` are © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, taken from [Overture Maps](https://overturemaps.org/) (`tools/airport_places.py`), and are under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/). The built-up areas in the same files are © ESA WorldCover 2021, contains modified Copernicus Sentinel data ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)).

The terminals, taxiways, aprons and gates in `site/layout/` are © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors as well (`tools/airport_layout.py`), under the same licence.

The sea, water, roads, railways and districts in `site/ground/` (`tools/airport_ground.py`) and the streets and buildings in `site/streets/` (`tools/airport_streets.py`) are © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors too, under the same licence; the built-up areas in `site/ground/` are ESA WorldCover's, as in `site/places/`.

The runway list in `site/rwgeo.json` comes from [OurAirports](https://ourairports.com/data/) (public domain) and, for the airports in its `osm` list, from OpenStreetMap (ODbL, as above). The airport list in `site/airports.json` comes from [mwgg/Airports](https://github.com/mwgg/Airports) (MIT licence), corrected and added to from OurAirports.

Run `python tests/test_gtg_route.py` for the offline tests (`pip install -r requirements.txt`), and `tests/offline/all.sh` for the checks of the page in a browser. `python gtg_route.py --calibrate` and `python tools/fit_to_gtg.py` redo the scaling against current data.

## Which flights are followed stays private

The repository, the site and the workflow logs are public, so none of them says which flights are followed. The list and the past routes are kept sealed on the branch `state` (`tools/vault.py`). The list opens only with a repository secret (`FLIGHTS_KEY`), and a flight's routes only with its flight number, which the page has once you type it. Your own times, positions and altitudes never leave the phone.

## What the numbers mean

- **Within about two days of the flight, moderate and worse turbulence is the official forecast.** The official grids need a WIFS account, which is only for aviation operators, but NOAA draws them as public map images. WTD reads the colours back into numbers: EDR from 0.14 up in steps of 0.02, at FL140, 180, 240, 270, 300, 340, 390 and 450, every 3 hours from 6 to 48 hours after each 6-hourly run. Values between those flight levels are interpolated. The idea of decoding these images comes from the open-source [jetcalm-data](https://github.com/JuicyPasta/jetcalm-data) project.
- **Rough air moved to where flights were really shaken.** From 24,000 ft up the official maps are mixed with a model that learned from 224 days of 2023: how much airliners' vertical rate and speed jumped about in level cruise ([adsb.lol](https://www.adsb.lol/)'s archive, Open Database License 1.0) and what 153,000 pilots' reports said ([Iowa Environmental Mesonet](https://mesonet.agron.iastate.edu/)). It shows about as much rough air as the official maps, partly in other places; severe stays where the official maps have it. `tools/learn_bumps.py` tests it every day on new flights and reports, and the site goes back to the official maps alone if it no longer beats them. On four days of December 2026 kept aside for the test, moderate covered 44% of the flights shaken most, against 31% with the official maps alone. The measurements (numbers only, no flights) are on the branch `bumps`.
- **Below 14,000 ft there is no official forecast, so the page shows WTD's own estimate from NOAA's GFS** at 1,000, 3,000, 6,000 and 10,000 ft (drawn as "less sure"): wind over the ground near the surface, rising air on sunny days through the mixed layer, wind shear above it, mountain waves and showers, turned into EDR. The same files carry cloud and icing (cloud at 0 to -20 °C) at those levels and FL140, and rain, snow, freezing rain or storms at the ground (the chart's grey cloud, blue dots and the bar along the ground strip). See `low_fields` in `gtg_route.py`.
- **Everything else is WTD's estimate.** That is EDR below 0.14 (so most of the "light" category), and any time the images don't cover. The page says which applies to your flight. The estimate follows the published GTG recipe with the inputs that are public: three of GTG's clear-air indices (Ellrod, Brown and frontogenesis over Richardson number) averaged on a common scale, plus a mountain-wave term (rough terrain under strong 700 hPa wind), taking the larger. Each run rescales it to the official values where both exist.
- **By default the forecast stops where the official maps end.** Run within two days of the flight. `--beyond-official` keeps going with the estimate described next.
- **With `--beyond-official`, each run learns the estimate from the official forecast.** The official maps cover about 16 forecast times. For those times the run has both the GFS forecast and the official answer, over the route's own region and in the current weather. It trains a model (boosted trees, scikit-learn) from 14 GFS quantities (the three indices and their parts, wind speed, storm cloud, the mountain-wave input, latitude and level) to the official EDR, and uses it for the times the maps don't reach. Every fourth official time is held back to set the scale and to check the result, and the page shows that check. If the model does no better than the formula there, or scikit-learn isn't installed, the formula is used.
- **How good that is.** On a run along one long route on 9 Dec 2026, on four held-back official times, the learned estimate found 62% of the official moderate-or-worse (EDR 0.20+) grid points and was right at 59% of the ones it called; the formula found 34% and was right at 42%. In a stricter test, trained on the first 36 hours and compared with the official forecast along the route at 45 and 48 hours, it called light-or-worse over 9.4% and 5.9% of the route cross-section against the official 5.6% and 5.6%; the formula called 21.6% and 19.9%. These checks are all inside the two days where the official forecast exists. Further out the GFS forecast itself is less sure of where the jet streams will be, so read days three and four as "rough air in this area".
- **The formula alone, against the official forecast worldwide** (9 Dec 2026, six forecast times, 70°S–70°N, on times it wasn't fitted to): it called EDR 0.20 or more over 4.5% of the airspace against the official 4.9%, found 47% of the official grid points at that level, and was right at 51% of the ones it called.
- **The estimate was first built and scored against NOAA's US-only GTG grids.** `tools/fit_to_gtg.py` fits its scale there and scores the result on times it wasn't fitted to. On 8–9 Dec 2026, over 950,000 grid points at FL240–FL440:
  - The estimate called light, moderate and severe as often as GTG did (light or worse: 31% against GTG's 29%; moderate or worse: 2.1% against 2.1%).
  - It gave the same category as GTG at 78% of points, and its EDR was within 0.02 of GTG's at half of them.
  - It ranks rough against smooth air well (0.91 on a scale where 0.5 is chance and 1 is perfect, for GTG's moderate-or-worse areas).
  - It is weakest on exactly where the small moderate patches sit: it had moderate at 27% of the grid points where GTG did. Treat a moderate patch as "rough air in this area", not as an exact position.
  - That check covers two winter days over the US. It says nothing direct about the tropics.
- **Flights months away show how bumpy it usually is.** No forecast reaches more than two days ahead, so further off the page shows on how many days the route is bumpy at that time of year. It comes from 25 years of past weather ([ERA5](https://cds.climate.copernicus.eu), Copernicus Climate Change Service, CC BY 4.0), read by a model that learned what WTD's maps show in such weather (`tools/usual.py`). From 24,000 ft up it is corrected by where airliners were really shaken in 2023 and where pilots reported moderate or worse since 2015. On days of December 2026 it never saw, it told shaken air from calm better than chance (0.72, where 0.5 is chance and 1 is perfect); without that correction it was 0.66. It says what is usual, not what your day will be like.
- **The forecast shown is scored every day against pilots' own reports**, by `tools/accuracy.py`: at the place and height of each report, and for whole flights with the forecast out at takeoff. The result of the last month is in the page under **Setup → Accuracy**; the counts of every day are on the branch [`accuracy`](https://github.com/ryanlleung/WTD/tree/accuracy). Nearly all reports come from North America, and pilots say little when it is smooth.
- **The estimate is also scored against pilot reports**, next to real GTG, by `tools/score_pireps.py`. On 184 reports over the US on 9 Dec 2026 (00:21–04:24 UTC, FL200–FL440), the two were about equal at telling moderate-or-worse reports from the rest: WTD 0.65 and GTG 0.66, where 0.5 is chance and 1 is perfect. GTG gave higher values at the rough reports (EDR 0.15 or more at 36% of them, against WTD's 24%). One evening is a small sample.
- **It doesn't see the bumps inside and around storms**, so read the storm strip as well.
- **The storm strip** shows storm-cloud (cumulonimbus) cover from the official maps where they have it. Elsewhere it shows where GFS forecasts deep convective cloud (tops above about FL240) near the track.
- **Categories** are by EDR: light from 0.14, moderate from 0.20 and severe from 0.45. Light starts at 0.14 because that is the lowest value the official maps show. Change them with `--thresholds`. EDR is the same for any aircraft, and large jets such as the 777 and A350 usually feel less than the category suggests.
- **Each value** is the highest within 40 km of the track (`--corridor-km`), blended between forecast hours.
- **The planned profile** assumes a 25-minute climb to `--cruise-fl` and a 30-minute descent.
- **Differences from Turbli:** Turbli has the official forecast as numbers at every altitude, follows the route the pilots filed and adjusts for each aircraft's wing loading. WTD reads the same forecast from map images (8 flight levels, with three more worked out between them, nothing below EDR 0.14), uses the great-circle route and shows the raw EDR.

## Status

First run against live NOAA data: 9 Dec 2026. `--source wafs` keeps the original GTG code for anyone with access to the WAFS files. It has never run against real files.

The map's Terrain layer (Layers menu) shades ground height from the open terrain tiles on AWS (Mapzen/Tilezen: SRTM, GMTED2010, ETOPO1 and others; registry.opendata.aws/terrain-tiles). `tools/terrain.py` turns them into small height tiles on each workflow run (kept in the Actions cache), and the page stretches the heights ×5 to ×40 (tap ×N in the menu) so mountains stand out.

## Licence

© 2026 Ryan Leung, all rights reserved: see [LICENSE](LICENSE). Versions up to commit 7d777eb were published under Apache 2.0 and stay so. Fonts and data from others keep their own licences: [THIRD_PARTY.md](THIRD_PARTY.md).
