"""Run with Python Playwright from the repo root. Uses only a synthetic saved route."""
import datetime as dt
import os
from pathlib import Path
from playwright.sync_api import sync_playwright


def stamp(hours):
    time = dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=hours)
    return time.isoformat(timespec="seconds").replace("+00:00", "Z")


def flight():
    route = [dict(lon=114+i, lat=22+i*.6) for i in range(24)]
    levels = list(range(140, 451, 20))
    return {
        "version": 2, "route": route, "levels_fl": levels,
        "thresholds": dict(light=.14, moderate=.2, severe=.45),
        "source": dict(run_utc=stamp(-2)), "generated_utc": stamp(0),
        "corridor_km": 100, "times_utc": [stamp(-2), stamp(18)],
        "edr": [[[.22 if 5 <= i < 8 else .05 for _ in levels]
                 for i in range(24)] for _ in range(2)],
        "default_flight": dict(dep_utc=stamp(2), duration_min=225, cruise_fl=370),
        "from": dict(code="HKG", name="Hong Kong", tz="Asia/Hong_Kong", **route[0]),
        "to": dict(code="KMQ", name="Komatsu", tz="Asia/Tokyo", **route[-1]),
    }


def serve(route):
    name = route.request.url.split("?")[0].split("/")[-1]
    if name in ("index.html", "app.js"):
        route.fulfill(path=Path("site", name))
    else:
        route.fulfill(status=404)


def check(browser, width, theme):
    page = browser.new_page(viewport={"width": width, "height": 800},
                            color_scheme=theme, service_workers="block")
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.route("**/*", serve)
    page.set_default_timeout(4000)
    page.goto("https://wtd.test/index.html")
    page.evaluate("d => localStorage.setItem('wtd:data', JSON.stringify(d))", flight())
    page.reload()
    page.wait_for_selector("#xs")
    assert page.locator("#xs").bounding_box()["y"] < 550
    assert "moderate" in page.inner_text("#nextHour").lower()
    page.click("#patchCard summary")
    assert "Moderate" in page.inner_text("#patches")
    for view in ["profile", "map", "space", "settings", "flight"] * 2:
        page.click(f"[data-page={view}]")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        if view in ("map", "profile", "flight"):
            canvas = "#map" if view == "map" else "#xs"
            page.wait_for_function("""id => {
              const c = document.querySelector(id);
              return c.offsetWidth > 0 && c.width === Math.round(c.offsetWidth * devicePixelRatio);
            }""", arg=canvas)
        if view == "profile":
            page.press("#inspect", "ArrowRight")
            page.wait_for_function("document.querySelector('#inspectLabel').textContent.includes('1 min')")
            page.click("#followTime")
            page.click("#returnFlight")
            page.wait_for_selector("#flightView")
        if view == "map":
            page.click("#mapView .full")
            page.keyboard.press("Escape")
    page.go_back()
    assert page.locator("main").get_attribute("data-view") == "settings"
    page.click("[data-page=flight]")
    page.evaluate("""() => Object.defineProperty(navigator, 'geolocation', {
        value: {
            watchPosition: (_, fail) => {queueMicrotask(() => fail({code: 1})); return 1},
            clearWatch: () => {}
        }
    })""")
    page.click("#gpsBtn")
    assert "blocked" in page.inner_text("#gpsMsg")
    page.click("[data-page=settings]")
    page.select_option("#mode", "manual")
    page.press("#manualT", "ArrowRight")
    page.click("[data-page=flight]")
    assert "set by hand" in page.inner_text("#nowWhere")
    page.set_viewport_size({"width": 844, "height": 390})
    page.wait_for_function("document.querySelector('#xs').width > 600")
    long_route = flight()
    long_route["default_flight"]["duration_min"] = 780
    for grid in long_route["edr"]:
        for row in grid[12:]:
            row[:] = [None] * len(row)
    page.evaluate("d => localStorage.setItem('wtd:data', JSON.stringify(d))", long_route)
    page.reload()
    assert "partial coverage" in page.inner_text("#nextHour")
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.getenv("CHROMIUM"))
        for width, theme in [(360, "dark"), (390, "light"), (430, "dark"), (1280, "light")]:
            check(browser, width, theme)
            print(width, theme, "passed")
        browser.close()
