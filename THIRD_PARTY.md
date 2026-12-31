# Third-party material

These keep their own licences. WTD's [LICENSE](LICENSE) doesn't cover them.

| What | From | Licence |
|---|---|---|
| `site/b612*.woff2` | [B612](https://github.com/polarsys/b612) | SIL OFL 1.1, in `site/b612-OFL.txt` |
| `site/airports.json` | [mwgg/Airports](https://github.com/mwgg/Airports) | MIT, below |
| Corrections and additions in `site/airports.json`, `site/rwgeo.json`, `site/apinfo.json` | [OurAirports](https://ourairports.com/data/) | Public domain |
| Runways in `site/rwgeo.json` of the airports in its `osm` list | © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, through [Overture Maps](https://overturemaps.org/) | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) |
| Time zones of airports added to `site/airports.json` | [timezonefinder](https://github.com/jannikmi/timezonefinder), from OpenStreetMap | MIT; ODbL 1.0 |
| `site/flown/` | Derived from [adsb.lol](https://www.adsb.lol/) | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) |
| `site/places/` | © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, through [Overture Maps](https://overturemaps.org/) | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) |
| `site/ground/`, `site/streets/` | © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, through [Overture Maps](https://overturemaps.org/) | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) |
| `site/layout/` | © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, from its planet file and through [Overture Maps](https://overturemaps.org/) | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) |
| Built-up areas in `site/places/` and `site/ground/` | © ESA WorldCover 2021, contains modified Copernicus Sentinel data | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| Past routes (`data/ways/`, `data/tracks/`, branch `state`), live aircraft | [adsb.lol](https://www.adsb.lol/) | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) |
| `data/flights/` | [Virtual Radar Server standing data](https://github.com/vradarserver/standing-data) | CC0 |
| Forecasts, airport reports, warnings, reports from aircraft, GOES images | NOAA / US National Weather Service | Public domain; the turbulence maps are made with the UK Met Office |
| Pilots' reports of 2023 and 2024, for testing and teaching (`tools/back_test.py`, `tools/learn_old.py`) | [Iowa Environmental Mesonet](https://mesonet.agron.iastate.edu/), Iowa State University | Public domain, credit appreciated |
| `site/usual/`, `tools/usual_model.txt.gz` | Contains modified Copernicus Climate Change Service information 2001 to 2026: [ERA5](https://doi.org/10.24381/cds.bd0915c6) (Hersbach et al.), through [Google's public copy](https://github.com/google-research/arco-era5). Neither the European Commission nor ECMWF is responsible for any use of it | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| Volcanic ash, Himawari images | [Japan Meteorological Agency](https://www.jma.go.jp/jma/en/copyright.html) (images through NOAA) | Free with credit |
| `geo/terrain/`, `geo/airports/` | Mapzen Terrain Tiles on AWS | [Credit to each source](https://github.com/tilezen/joerd/blob/master/docs/attribution.md) |
| Coastlines, borders, lakes, cities | [Natural Earth](https://www.naturalearthdata.com/) | Public domain |
| `.claude/skills/make-interfaces-feel-better/` (for working on WTD, not part of the site) | [jakubkrehel/make-interfaces-feel-better](https://github.com/jakubkrehel/make-interfaces-feel-better), commit 120bddc | MIT, in its `LICENSE` |
| `.claude/skills/mobile-native/` (the same) | [emilkowalski/skills](https://github.com/emilkowalski/skills), commit 3ee2f06 | MIT, in its `LICENSE` |
| Idea of decoding NOAA's map images | [jetcalm-data](https://github.com/JuicyPasta/jetcalm-data) | MIT, below |

Flight paths and routes collected later from adsb.lol, on the site and on this repository's data branches, are under the ODbL too. Anyone may download, share and reuse those files under it.

## For now only

| Source | Terms | Used for |
|---|---|---|
| [OpenSky Network](https://opensky-network.org) | Research and non-commercial use; a written licence for any live product; no passing on | Which aircraft flew a followed flight that adsb.lol has no good path of, and when |

Used since 31 December 2026 because WTD is the owner's own research and not a product yet. **Switch it off before WTD is sold, advertised or shared widely**: `ON` in `tools/opensky.py` and `OPENSKY` in `site/app.js`. What it gave then leaves the saved files at the next run of `track.yml`.

## Not to be used

Looked at on 30 December 2026. WTD must not take data from these unless their owners agree or a plan is paid for, even while it earns nothing:

| Source | Why |
|---|---|
| adsbdb | Its routes need David J Taylor's permission |
| adsb.fi | Personal use only |
| airplanes.live | Commercial use needs a paid plan |
| Mictronics' aircraft list | No licence given |

Before adding a source: read its terms, add it to the table above and, if it asks for credit, to Data sources in Setup (`site/index.html`).

## MIT License

Copyright (c) 2014 mwgg (Airports)

Copyright (c) 2026 Jackson Darrow (jetcalm-data)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
