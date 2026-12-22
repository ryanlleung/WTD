#!/usr/bin/env python3
"""Volcanic ash advisories (VAA) from the Tokyo VAAC, as warning outlines for the page.

    from vaac import tokyo_ash; tokyo_ash()   # used by tools/sigmets.py

The Tokyo Volcanic Ash Advisory Centre (JMA) lists its advisories on a public page; each
advisory's text gives the ash cloud seen now and forecast +6, +12 and +18 h, as polygons
with a height band. The newest advisory of each volcano from the last 30 hours is read,
unless it says no more advisories will follow. Each cloud becomes one entry shaped like a
SIGMET (hazard "VA", "vaa": true), valid 3 hours either side of its time (the observed
cloud from its time), so the page shows the cloud nearest the moment it draws.
Standard library only; prints and returns None if the site doesn't answer.
"""
import calendar
import html
import os
import re
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import gtg_route as g  # noqa: E402  (its http_get tries again; standard library only at import)

BASE = "https://www.data.jma.go.jp/vaac/data/"
HOURS = 30
HALF = 3 * 3600


def get(url):
    return g.http_get(url, timeout=40, tries=3).decode("utf-8", "replace")


def listing(page, now):
    """[(issued epoch, volcano, text url)] from the list page, newest first, within HOURS."""
    out = []
    for m in re.finditer(r'<td style="DISPLAY: none">(\d{4})/(\d\d)/(\d\d) (\d\d):(\d\d):\d\d</td>(.*?)href="(TextData/[^"]+_Text\.html)"', page, re.S):
        t = calendar.timegm(tuple(int(x) for x in m.group(1, 2, 3, 4, 5)) + (0, 0, 0, 0))
        cells = re.findall(r"<td>([^<]*)</td>", m.group(6))
        if now - t <= HOURS * 3600 and cells:
            out.append((t, cells[-2].strip() if len(cells) >= 2 else cells[0].strip(), BASE + m.group(7)))
    return sorted(out, reverse=True)


def deg(s):
    """N5640 / E16116 -> 56.67 / 161.27"""
    d = s[1:]
    v = int(d[:-2]) + int(d[-2:]) / 60
    return round(-v if s[0] in "SW" else v, 2)


def fl_ft(s):
    return 0 if s == "SFC" else int(s[2:]) * 100


def parse(text):
    """{volcano, pos, nr, clouds: [{t, fcst, base, top, pts}]} or None, from one advisory's text."""
    t = html.unescape(re.sub(r"<[^>]+>", "\n", re.sub(r"(?i)<br\s*/?>", "\n", text)))
    t = re.sub(r"[ \t]*-[ \t]*\n", " - ", t)          # polygons wrap onto the next line after a dash
    dtg = re.search(r"DTG:\s*(\d{4})(\d\d)(\d\d)/(\d\d)(\d\d)Z", t)
    if not dtg:
        return None
    y, mo, d0 = (int(x) for x in dtg.group(1, 2, 3))
    issued = calendar.timegm((y, mo, d0, int(dtg.group(4)), int(dtg.group(5)), 0, 0, 0, 0))

    def when(day, hhmm):                               # day of month near the issue time
        best = None
        for dm in (-1, 0, 1):
            yy, mm = y + (mo + dm - 1) // 12, (mo + dm - 1) % 12 + 1
            try:
                e = calendar.timegm((yy, mm, int(day), int(hhmm[:2]), int(hhmm[2:]), 0, 0, 0, 0))
            except Exception:
                continue
            if abs(e - issued) < 2 * 86400 and (best is None or abs(e - issued) < abs(best - issued)):
                best = e
        return best

    vol = re.search(r"VOLCANO:\s*([^\n]+)", t)
    name = re.sub(r"\s+\d+$", "", vol.group(1).strip()) if vol else "?"
    psn = re.search(r"PSN:\s*([NS]\d{4})\s+([EW]\d{5})", t)
    nr = re.search(r"ADVISORY NR:\s*(\S+)", t)
    obs = re.search(r"OBS VA DTG:\s*(\d\d)/(\d{4})Z", t)
    clouds = []
    for m in re.finditer(r"(OBS VA CLD|FCST VA CLD \+(\d+) HR):\s*(.*?)(?=\n(?:OBS|FCST|RMK|NXT)|$)", t, re.S):
        body = m.group(3).replace("\n", " ")
        fh = int(m.group(2)) if m.group(2) else 0
        tm = re.match(r"\s*(\d\d)/(\d{4})Z", body)
        at = when(*tm.groups()) if tm else (when(*obs.groups()) if obs and not fh else issued + fh * 3600)
        for lay in re.finditer(r"(SFC|FL\d{3})/(FL\d{3})\s+((?:[NS]\d{4}\s+[EW]\d{5}(?:\s*-\s*)?)+)", body):
            pts = [[deg(a), deg(b)] for a, b in re.findall(r"([NS]\d{4})\s+([EW]\d{5})", lay.group(3))]
            if len(pts) >= 3:
                clouds.append({"t": at, "fcst": fh, "base": fl_ft(lay.group(1)), "top": fl_ft(lay.group(2)), "pts": pts})
    ended = bool(re.search(r"NXT ADVISORY:\s*NO FURTHER", t))
    return {"volcano": name.title(), "pos": [deg(psn.group(1)), deg(psn.group(2))] if psn else None,
            "nr": nr.group(1) if nr else None, "issued": issued, "ended": ended, "clouds": clouds}


def as_warnings(adv, now):
    """SIGMET-shaped entries for the page, one per cloud, dropping those already past."""
    out = []
    for c in adv["clouds"]:
        f, to = (c["t"] if not c["fcst"] else c["t"] - HALF), c["t"] + HALF
        if to < now:
            continue
        out.append({"hazard": "VA", "vaa": True, "volcano": adv["volcano"], "fcst": c["fcst"], "at": c["t"],
                    "from": f, "to": to, "base": c["base"], "top": c["top"], "fir": "Tokyo VAAC " + (adv["nr"] or ""), "pts": c["pts"]})
    return out


def tokyo_ash(now=None):
    now = now or int(time.time())
    try:
        rows = listing(get(BASE + "vaac_list.html"), now)
    except Exception as e:
        print(f"  Tokyo VAAC list didn't load: {e!r}", flush=True)
        return None
    seen, out = set(), []
    for t, volcano, url in rows:
        if volcano in seen:
            continue
        seen.add(volcano)
        try:
            adv = parse(get(url))
        except Exception as e:
            print(f"  Tokyo VAAC advisory {url} didn't load: {e!r}", flush=True)
            continue
        if adv and not adv["ended"]:
            out += as_warnings(adv, now)
    print(f"  volcanic ash: {len(out)} clouds from {len(seen)} volcanoes (Tokyo VAAC)", flush=True)
    return out
