# Flight replay (T3 fixtures)

Two **synthetic** flights, replayed through the page's own position code with a fake clock and simulated fixes. Eight scenarios run in about half a second. Nothing here reads the network or the real date, and nothing here is a real itinerary or a real location log.

```sh
node replay/replay.mjs                                    # every scenario: checks and a summary
node replay/replay.mjs short_intl:no_takeoff_press --timeline 5   # one scenario, events and a row every 5 min
node replay/replay.mjs --json /tmp/traces                 # full traces as JSON, one file per scenario
node replay/replay.mjs --check                            # what runs on every pull request: see below
node replay/replay.mjs --record                           # accept the current results as the baseline
node replay/replay.mjs --app /tmp/app_changed.js --check  # try a changed copy of app.js
node replay/replay.mjs --export /tmp/site --anchor 2031-05-02   # the oceanic flight's past tracks as sealed data/tracks files
```

It needs Node 18 or later and no packages. `--check` exits non-zero when any check differs from `baseline.json` (better or worse), when two runs of the same scenario differ, or when moving the flight to another calendar day changes anything but the clock labels.

## The flights

| Fixture | What it is | What happens |
|---|---|---|
| `short_intl` | TST101, Singapore 22:50 to Bangkok, 2 h 25 gate to gate, one hour of time difference, crosses local midnight at both ends | Forecast refreshed three times before departure, each time from a newer run. 35 min late off the ground. GPS for 34 min, then a 35 min outage. A seat-back distance to one city that fits two places on the route. Steps down from FL360 to FL320. Offline from 25 min before departure. |
| `oceanic_overnight` | TST900, Honolulu 23:15 to Manila, 12 h gate to gate, across the date line | 75 min late and the passenger never presses Took off now. GPS for half an hour after takeoff, then the screen is off for 2 h 40. On waking: a cached fix 3.5 h old, then a network fix 900 km off with 8 km accuracy. Time to destination from the seat-back screen. Step climbs FL340, 360, 380, with 36,000 ft typed by hand. Weaving 36 to 44 km off track for 90 min (around the page's 40 km threshold). Three seat-back distances that disagree by about 200 km. A 120 km weather detour, then GPS again. A GPS fix that arrives after a newer seat-back correction but was taken before it. Two newer forecast runs come out after the phone goes offline; the last refresh at the gate is cut off. Past tracks seen only within 350 km of the airports. |

Scenarios change one thing each: `short_intl` has `no_takeoff_press`, `missing_altitude`, `utc_midnight` (the same flight at 07:30, crossing midnight UTC) and `boundary_40km`. `oceanic_overnight` has `stale_prep` (prepared 32 h ahead, so the saved forecast ends about 7 h into the flight) and `pressed_takeoff`.

All four airports are in zones without daylight saving, so the flights are the same on any day. The fixtures give every time relative to the scheduled departure (`sched+95`), the actual takeoff (`takeoff+40`), landing (`land`) or another event's id; `--anchor` picks the calendar day (default 2031-03-14) and `--check` also runs 2033-10-02 and compares.

## How it works

- `lib/fixture.mjs` turns a fixture into a timeline: the true path (the planned great circle pushed sideways by `actual.path`, flown levels from `actual.profile`), GPS fixes with seeded noise (`seed`, splitmix32, the same in every engine), seat-back distances worked out from the true position and rounded to 10 km as the screens do, and WAFS runs every 6 h whose maps come out from 4 h to 7 h after the run time, each run placing the fixture's turbulence patches slightly wrong by an amount that grows with lead time. A refresh gets the newest map for each 3-hourly time, as the workflow's mirror does.
- `lib/extract.mjs` reads functions out of `site/app.js` by name: `bracket`, `planFl`, `gcPoint`, `densify`, `timing`, `locate`, `nearestOn`, `follow`, `fixKind`, `takeFix`, `current`, `ifeSolve`, `leftAt`, `tooFar` and a few constants. They run in a `vm` sandbox whose `Date` is the fake clock (`lib/clock.mjs`). If one of these is renamed, the harness says which.
- `lib/app.mjs` repeats, line for line, the few steps that sit inside UI handlers: the Took off now button, `ifeFix` (distances, time to destination, altitude), the route bend in `buildWorld` and the position part of `buildFlight`'s cut. Each is marked "mirrors". These are the copies to delete once the hooks below exist.
- `lib/run.mjs` steps the clock a minute at a time and delivers each event at its moment. Fixes are dropped while the screen is off, because `watchPosition` doesn't call back then. Each row records the truth (place, level, minutes along the plan), what the page would show (`current()`: minutes, level, the "how" line, whether the route is bent) and the error. Both are measured as minutes along the **unbent** plan, so a route bent through a bad fix can't hide its own error.
- `lib/checks.mjs` turns the T3 exit criteria into checks with limits. Each gives pass, FAIL, or hook (the page doesn't report that yet).

## What the current page does (baseline of 22 Dec 2026)

`baseline.json` has every result. In short:

- **Passes:** progress with GPS, between fixes and after GPS stops (the position moves on from the last fix, at the pace the fixes show); a level typed by hand is kept when GPS altitude differs; without GPS altitude the page says the level is planned; weaving near 40 km switches the bent route on and off only once; a 120 km detour is followed; a fix 900 km off with 8 km accuracy, an old fix and one taken before a newer seat-back correction are refused; distances that disagree by 200 km are refused; one distance that fits two places picks the one the last GPS fix allows; time to destination is right on a flight faster than planned; the page never calls a clock estimate GPS.
- **One failure is left, and is accepted:** with a late departure, no GPS and nobody pressing Took off now, the page shows the flight in the air while it is still at the gate (35 and 75 min ahead at takeoff). The phone has nothing to know it by. With GPS on at the gate, or with the button, it is right.
- **Not reported yet (hook):** how sure the position is, a machine-readable source, and where the saved forecast ends (T2).

Until 22 Dec a fix was frozen for 10 minutes and then dropped for the schedule's clock (up to 73 min wrong), and bad input was taken as given.

## Hooks the app would need

Listed so the thread that owns `site/app.js` can add them; nothing here edits it.

1. **One clock.** A `now()` used everywhere the position code reads `Date.now()` (`current`, `follow`, the bend in `buildWorld`, `ifeFix`, the GPS callback, the forecast age in `render`), answering from `window.WTD_CLOCK` when a test sets it. In a browser, Playwright's `page.clock` can stand in today, but not inside the two unpacking workers.
2. **Event entry points without the DOM.** `onFix({lat, lon, alt, acc, ts})`, `onSeatback([{lat, lon, km}])`, `onTimeLeft(min)`, `onAltitude(ft)`, `onTookOff()`, each doing what the handlers do now after reading their inputs. Then `lib/app.mjs` calls these and its mirrors go.
3. **A position answer with its evidence.** `current()` adding `source` (`"gps"`, `"seatback"`, `"clock-takeoff"`, `"clock-schedule"`, `"manual"`), `fixAge` (min), `acc` (km, where known) and `unc` (minutes either way). The checks read `st.source` and `st.unc` as soon as they exist.
4. **The route bend as a pure function** of the route and the bend, used by `buildWorld`, so the replay doesn't copy it.
5. **Coverage for T2.** `st.coverage` (or a separate function) saying `"ok"`, `"gap"` or `"expired"` at the current moment, with the issue time of the map in use.
6. **A way to reach these from tests.** The code is inside a block, so expose a test object only when asked (for example `globalThis.WTD_TEST` when `location.search` has `test`), or move the position code to its own file that `app.js` and Node can both load.

## Not done here

- No browser run: the harness drives the extracted code in Node. A Playwright version would feed the same fix list to `context.setGeolocation` with `page.clock`, and needs synthetic forecast files in the mirror format (`gtg_route.save_mirror_tile`), which `runField` could produce. That belongs with the T0 local copy of the site.
- The forecast column is a stand-in (turbulence patches, a category at the page's position and at the true one) to show what a position error costs and which run is in use. It is not the page's own forecast reading.
