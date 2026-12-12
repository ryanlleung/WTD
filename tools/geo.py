"""Borders, regions (states, provinces, prefectures) and cities for the page's map overlay,
from Natural Earth (public domain), packed small. Run by the workflow; the result is kept
between runs (actions/cache keyed on this file), as the sources only change with Natural
Earth releases. Claude's sessions can't reach the sources, so this only runs on GitHub.

    python tools/geo.py OUT_DIR [CACHE_DIR]

Lines are simplified (Douglas-Peucker), put on a 0.01 degree grid and written as
[lon0, lat0, dlon1, dlat1, ...] in hundredths of a degree. Cities are
[name, lon, lat, rank] with rank 1 (5 million people or more) to 5 (50,000 or more), so the page
can show the big ones when zoomed out and more as it zooms in.
"""
import json
import os
import shutil
import sys
import urllib.request

SRC = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/{ref}/geojson/{name}.geojson"
REFS = ["v5.1.2", "master"]
LINES = {"borders": ("ne_50m_admin_0_boundary_lines_land", 0.02),
         "regions": ("ne_10m_admin_1_states_provinces_lines", 0.03)}
CITIES = "ne_10m_populated_places_simple"
RANKS = [(5e6, 1), (1e6, 2), (3e5, 3), (1e5, 4), (5e4, 5)]


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def fetch(name):
    last = None
    for ref in REFS:
        url = SRC.format(ref=ref, name=name)
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "wtd-geo"}), timeout=120) as r:
                return json.loads(r.read())
        except Exception as e:        # try the next ref
            last = e
    raise RuntimeError(f"{name}: {last}")


def simplify(pts, tol):
    """Douglas-Peucker on [(lon, lat)], keeping the ends."""
    n = len(pts)
    if n < 3:
        return pts
    keep = [False] * n
    keep[0] = keep[-1] = True
    stack = [(0, n - 1)]
    while stack:
        a, b = stack.pop()
        (x0, y0), (x1, y1) = pts[a], pts[b]
        dx, dy = x1 - x0, y1 - y0
        L = (dx * dx + dy * dy) ** 0.5
        best, at = -1.0, -1
        for i in range(a + 1, b):
            x, y = pts[i]
            d = abs(dy * (x - x0) - dx * (y - y0)) / L if L else ((x - x0) ** 2 + (y - y0) ** 2) ** 0.5
            if d > best:
                best, at = d, i
        if at > 0 and best > tol:
            keep[at] = True
            stack += [(a, at), (at, b)]
    return [p for p, k in zip(pts, keep) if k]


def pack_line(pts):
    out, px, py = [], None, None
    for lon, lat in pts:
        x, y = round(lon * 100), round(lat * 100)
        if px is None:
            out += [x, y]
        elif (x, y) != (px, py):
            out += [x - px, y - py]
        px, py = x, y
    return out if len(out) >= 4 else None


def lines_of(gj):
    for f in gj["features"]:
        g = f.get("geometry") or {}
        if g.get("type") == "LineString":
            yield g["coordinates"]
        elif g.get("type") == "MultiLineString":
            yield from g["coordinates"]


def build_lines(name, tol):
    gj = fetch(name)
    out, n_in, n_out = [], 0, 0
    for ln in lines_of(gj):
        pts = [(float(p[0]), float(p[1])) for p in ln]
        n_in += len(pts)
        s = simplify(pts, tol)
        p = pack_line(s)
        if p:
            out.append(p)
            n_out += len(p) // 2
    return {"v": 1, "q": 100, "lines": out}, f"{len(out)} lines, {n_in} -> {n_out} points"


def build_cities():
    gj = fetch(CITIES)
    rows = []
    for f in gj["features"]:
        pr = f.get("properties") or {}
        pop = pr.get("pop_max") or 0
        rank = next((r for lim, r in RANKS if pop >= lim), None)
        if rank is None:
            continue
        if pr.get("adm0cap") and rank > 2:
            rank -= 1                    # capitals a step earlier
        lon, lat = pr.get("longitude"), pr.get("latitude")
        if lon is None or lat is None:
            lon, lat = (f.get("geometry") or {}).get("coordinates", [None, None])[:2]
        name = pr.get("name") or pr.get("nameascii")
        if name is None or lon is None:
            continue
        rows.append((rank, -pop, name, round(float(lon) * 100), round(float(lat) * 100)))
    rows.sort()
    return {"v": 1, "q": 100, "c": [[n, x, y, r] for r, _, n, x, y in rows]}, f"{len(rows)} cities"


def main():
    out, cache = sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else None
    os.makedirs(out, exist_ok=True)
    names = list(LINES) + ["cities"]
    if cache and all(os.path.exists(os.path.join(cache, n + ".json")) for n in names):
        for n in names:
            shutil.copy(os.path.join(cache, n + ".json"), os.path.join(out, n + ".json"))
        note = "from the cache"
    else:
        notes = []
        for n in names:
            try:
                d, what = build_cities() if n == "cities" else build_lines(*LINES[n])
            except Exception as e:
                log(f"{n}: failed: {e}")
                notes.append(f"{n} failed")
                continue
            for dst in [out] + ([cache] if cache else []):
                os.makedirs(dst, exist_ok=True)
                with open(os.path.join(dst, n + ".json"), "w") as f:
                    json.dump(d, f, separators=(",", ":"), ensure_ascii=False)
            notes.append(f"{n}: {what}")
        note = "; ".join(notes)
    sizes = ", ".join(f"{n} {os.path.getsize(os.path.join(out, n + '.json')) / 1024:.0f} KB"
                      for n in names if os.path.exists(os.path.join(out, n + ".json")))
    print(f"::notice title=Map overlays::{sizes} ({note})")


if __name__ == "__main__":
    main()
