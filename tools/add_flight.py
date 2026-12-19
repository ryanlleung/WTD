#!/usr/bin/env python3
"""Add a looked-up flight to flights.txt, so the next forecast run collects its past paths.

    python tools/add_flight.py flights.txt CX235 HKG LHR [CPA235]

Run by .github/workflows/track.yml, which the page starts when a flight it looks up has no
paths on the site yet. Prints "added", "listed" (already there) or "bad: <why>". Flights added
this way end in "# auto"; only the newest AUTO_KEEP are kept, so the list (and OpenSky's daily
allowance) doesn't grow without end. Lines written by hand are never touched.
"""
import json
import os
import re
import sys
import time

AUTO_KEEP = 25
AUTO = "# auto"
FLIGHT_RE = re.compile(r"^[A-Z0-9]{2}[A-Z]?\d{1,4}[A-Z]?$")


def add(text, flight, frm, to, codes, today=None, callsign=None):
    """(new text, what happened). callsign: the radio callsign (CPA235), if the page knows it."""
    flight, frm, to, callsign = (str(x or "").replace(" ", "").upper() for x in (flight, frm, to, callsign))
    if not re.match(r"^[A-Z]{3}[0-9]{1,4}[A-Z]{0,2}$", callsign):
        callsign = ""
    if not FLIGHT_RE.match(flight):
        return text, "bad: flight number"
    if frm not in codes or to not in codes or frm == to:
        return text, "bad: airports"
    lines = text.splitlines()
    for ln in lines:
        w = ln.split("#")[0].upper().split()
        if len(w) >= 3 and w[0] == flight:     # one file per flight number (tools/tracks.py)
            return text, "listed" if (w[1], w[2]) == (frm, to) else "bad: listed for another route"
    auto = [i for i, ln in enumerate(lines) if ln.rstrip().endswith(AUTO)]
    drop = set(auto[:max(0, len(auto) - AUTO_KEEP + 1)])           # oldest first
    lines = [ln for i, ln in enumerate(lines) if i not in drop]
    day = today or time.strftime("%Y-%m-%d", time.gmtime())
    lines.append(f"{flight} {frm} {to}{' ' + callsign if callsign else ''}  # looked up on the page {day} {AUTO}")
    return "\n".join(lines) + "\n", "added"


def main(argv):
    if len(argv) not in (5, 6):
        raise SystemExit(__doc__)
    here = os.path.dirname(os.path.abspath(__file__))
    ap = json.load(open(os.path.join(here, "..", "site", "airports.json"), encoding="utf-8"))
    codes = {a[0] for a in ap["airports"]}
    text = open(argv[1], encoding="utf-8").read()
    new, what = add(text, argv[2], argv[3], argv[4], codes, callsign=argv[5] if len(argv) > 5 else None)
    if new != text:
        open(argv[1], "w", encoding="utf-8").write(new)
    print(what)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
