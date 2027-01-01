# Offline and refresh checks (synthetic data)

Everything here uses made-up forecast files (`make_fixture.py`), a fixed clock (2030-01-15 07:00Z) and
a local server that mimics GitHub Pages under `/WTD/`, so the service worker's scope and relative URLs
match production. Nothing calls NOAA, GitHub or any other live service. Needs the packages in
`requirements.txt`, Node and Playwright with Chromium.

`tests/offline/all.sh` runs every check at once, each on its own copy and port (about 90 s), and is what runs on
pull requests. By hand, one at a time:

```sh
python tests/test_gtg_route.py                          # the existing offline suite
python tests/offline/make_fixture.py /tmp/wtd-offline    # site copy + synthetic runs A (00Z) and B (06Z), ~85 KB
python tests/offline/serve.py /tmp/wtd-offline 8765 &    # http://127.0.0.1:8765/WTD/
node tests/offline/refresh_interrupt.js http://127.0.0.1:8765 /tmp/wtd-out      # KEEP=1 or 3, PAIR=LHR-FRA or LAX-NRT
node tests/offline/cache_owner.js http://127.0.0.1:8765 /tmp/wtd-offline /tmp/wtd-out
node tests/offline/route_pick.js http://127.0.0.1:8765 /tmp/wtd-offline   # a flight number listed for two routes (adds a synthetic sealed route file (seal.js))
node tests/offline/one_clock.js http://127.0.0.1:8765 /tmp/wtd-out        # every screen has the same landing and takeoff time; undo; slow lists
node tests/offline/usual.js http://127.0.0.1:8765 /tmp/wtd-out            # flights months away: how bumpy it usually is there
node tests/offline/here_history.js http://127.0.0.1:8765 /tmp/wtd-out     # entered positions: kept with their time, drawn, pace, delete
node tests/offline/tap_card.js http://127.0.0.1:8765 /tmp/wtd-out         # the card of a tap on the map: beside the spot, whole, clear of the buttons, goes with the map
node tests/offline/alt_quick.js http://127.0.0.1:8765 /tmp/wtd-out        # the Position sheet's altitude: stepper, quick levels, Auto
node tests/offline/track_ask.js http://127.0.0.1:8765 /tmp/wtd-offline    # a flight with no paths asks GitHub (mocked) to collect them, then follows the file
node tests/offline/flight_clock.js http://127.0.0.1:8765                  # GPS before, during and after a flight, switching flights, the date line, the age of warnings
node tests/offline/one_screen.js http://127.0.0.1:8765 /tmp/wtd-out        # the one-screen layout at five sizes, views, sheets, every control pressed
node tests/offline/flight_numbers.js http://127.0.0.1:8765 /tmp/wtd-offline /tmp/wtd-out   # the flight search: airports, whole cities, countries, flights by airline, a number
node tests/offline/aircraft.js http://127.0.0.1:8765 /tmp/wtd-offline /tmp/wtd-out   # the aircraft card
node tests/offline/airport_zoom.js /tmp/wtd-out LHR,JFK,HND               # not a check: the airport map at eleven widths side by side, to judge how it zooms in (needs the network)
node tests/offline/globe_warnings.js http://127.0.0.1:8765 /tmp/wtd-out     # 60 made-up warnings: none blinks while the globe is still, turned or zoomed
node tests/offline/globe_zoom.js http://127.0.0.1:8765                    # the globe zooms in as far as the flat map, on the fingers; route and world buttons; its view is kept
node tests/offline/hour_labels.js http://127.0.0.1:8765                   # the +3h labels: turning the globe swaps none, zooming in only adds
node tests/offline/globe_tilt.js http://127.0.0.1:8765 /tmp/wtd-out         # the globe at an angle: turbulence and flight at their heights, sliders, gestures, over the pole, no graphics chip
node tests/offline/flight3d.js http://127.0.0.1:8765 /tmp/wtd-out           # the 3D view: long routes straight from above, the turbulence along them, also without a graphics chip
node tests/offline/controls.js http://127.0.0.1:8765 /tmp/wtd-out           # drag, glide, wheel, taps, zoom buttons, compass and keys on every map
node tests/offline/big_screen.js http://127.0.0.1:8765                       # a 4K screen: the ground as a picture, fewer points where graphics are slow
node tests/offline/accuracy.js http://127.0.0.1:8765 /tmp/wtd-offline /tmp/wtd-out   # the accuracy score in Setup
node tests/offline/move.js http://127.0.0.1:8765 http://127.0.0.1:8766 /tmp/wtd-a /tmp/wtd-b   # moving to a new address with the saved flights: two copies, two servers
node tests/offline/weak_wifi.js http://127.0.0.1:8765                     # connected but nothing answers: the saved flight opens and is read again
```

`refresh_interrupt.js` runs four fresh browser starts on one profile: (1) online with run A, load a
flight and press Download for offline; (2) cold start offline; (3) online with run B published but the
connection dropped on every B forecast file after the first `KEEP`; (4) cold start offline again; (5) online with run B whole. After
steps 2 and 4 it opens the All times map at its last time and delays the departure by 3 h. It prints the
page's messages, which caches exist, how many run A and run B files are kept, and writes screenshots.

`cache_owner.js` saves a flight, adds an unrelated cache on the same origin (as another
`<user>.github.io/<repo>/` page would have), publishes version "next" of the page in the fixture folder,
and checks what survives, then reopens offline.

`serve.py` phases: `GET /__ctl?phase=A`, `phase=B`, `phase=cut&keep=N`.
