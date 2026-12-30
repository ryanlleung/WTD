#!/usr/bin/env python3
"""Flight numbers by pair of airports, for the page's flight search.

    python tools/flight_numbers.py OUT_DIR

From Virtual Radar Server's standing data (CC0, github.com/vradarserver/standing-data): which airports each airline's
numbers fly between, kept up by its users. Writes one file per first letter of the departure airport, <letter>.json:
{"airlines": {"CPA": ["CX", "Cathay Pacific"]}, "from": {"HKG": {"HND": "CPA542,548|ANA814"}}}, the airline with the most
numbers first; one per first character of the airline's two-letter code, no<character>.json, to search by number:
{"CPA": ["CX", "Cathay Pacific", "542HKGHND,543HNDHKG"]}, one entry per number and leg; and index.json, with "codes": {"CPA": "CX"} for
numbers typed as callsigns. The routes change slowly, so the published files (WTD_SITE) are taken over for a week.
"""
import csv
import io
import json
import os
import sys
import tarfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, ".."))
import gtg_route as g  # noqa: E402

SOURCE = "https://codeload.github.com/vradarserver/standing-data/tar.gz/refs/heads/main"
CODE = 3                # raise it when the files' contents change, so the published ones aren't taken over
KEEP_S = 7 * 86400
LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
# freight airlines: nobody looks these up as passengers
CARGO = set("ABW ABX AHK ATN BCS BOX CAO CKK CKS CLX CSS CYZ DAE DHK DHX FDX GEC GTI ICL KYE MPH NCA PAC SOO SQC TAY UPS".split())


def table(blob):
    return list(csv.DictReader(io.StringIO(blob.decode("utf-8-sig"))))


def read_tar(blob):
    """(airlines, routes) rows from the repository's archive, read in memory."""
    airlines, routes = [], []
    with tarfile.open(fileobj=io.BytesIO(blob), mode="r|gz") as tar:
        for m in tar:
            path = m.name.split("/", 1)[-1]
            if not m.isfile() or not path.endswith(".csv"):
                continue
            if path == "airlines/schema-01/airlines.csv":
                airlines = table(tar.extractfile(m).read())
            elif path.startswith("routes/schema-01/"):
                routes += table(tar.extractfile(m).read())
    return airlines, routes


def by_pair(airlines, routes, iata):
    """{letter: file} from the rows; iata: {ICAO airport code: IATA code}. A number with stops counts for each leg.
    Callsigns with letters in the number (BAW31B) are left out: they aren't the number on the ticket."""
    names = {a["Code"]: [a["IATA"], a["Name"]] for a in airlines if a.get("IATA") and len(a["Code"]) == 3 and a["Code"] not in CARGO}   # the page reads a code as three letters
    pairs = {}
    for r in routes:
        al, no = r["AirlineCode"], r["Number"]
        if al not in names or not no.isdigit() or not 0 < int(no) < 10000:
            continue
        ends = [iata.get(p) for p in r["AirportCodes"].split("-")]
        for a, b in zip(ends, ends[1:]):
            if a and b and a != b:
                pairs.setdefault(a, {}).setdefault(b, {}).setdefault(al, set()).add(int(no))
    out = {}
    for a in sorted(pairs):
        f = out.setdefault(a[0], {"airlines": {}, "from": {}})
        f["from"][a] = {}
        for b in sorted(pairs[a]):
            order = sorted(pairs[a][b].items(), key=lambda x: (-len(x[1]), x[0]))
            f["from"][a][b] = "|".join(al + ",".join(map(str, sorted(nos))) for al, nos in order)
            f["airlines"].update({al: names[al] for al, _ in order})
    return out


def by_number(files):
    """{"no" + first character of the IATA airline code: {ICAO code: [IATA code, name, "20FRAJFK,20LHRFRA"]}} from by_pair's
    files, one entry per number and leg."""
    out = {}
    for f in files.values():
        for a, to in f["from"].items():
            for b, text in to.items():
                for part in text.split("|"):
                    al = part[:3]
                    iata, name = f["airlines"][al]
                    out.setdefault("no" + iata[0], {}).setdefault(al, [iata, name, []])[2].extend((int(n), a + b) for n in part[3:].split(","))
    return {c: {al: [i, n, ",".join(f"{no}{legs}" for no, legs in sorted(rows))] for al, (i, n, rows) in sorted(d.items())} for c, d in sorted(out.items())}


def published(site, now):
    """The site's own files while they are under a week old and made by this code, else None."""
    if not site:
        return None
    try:
        index = json.loads(g.http_get(f"{site}/data/flights/index.json", timeout=30, tries=2))
        if index.get("code") != CODE or not 0 <= now - index["fetched"] < KEEP_S:
            return None
        return index, {c: json.loads(g.http_get(f"{site}/data/flights/{c}.json", timeout=30, tries=2)) for c in index["letters"]}
    except Exception:
        return None


def main(argv):
    if len(argv) != 2:
        raise SystemExit(__doc__)
    now = int(time.time())
    old = published(os.environ.get("WTD_SITE", "").rstrip("/"), now)
    if old:
        index, files = old
    else:
        with open(os.path.join(HERE, "..", "site", "airports.json"), encoding="utf-8") as f:
            iata = {a[1]: a[0] for a in json.load(f)["airports"] if a[1]}
        files = by_pair(*read_tar(g.http_get(SOURCE)), iata)
        n = sum(len(to) for f in files.values() for to in f["from"].values())
        if n < 10000:
            raise SystemExit(f"only {n} pairs of airports: the source has changed")
        files.update(by_number(files))
        index = {"fetched": now, "code": CODE, "source": "Virtual Radar Server standing data (CC0)", "pairs": n, "letters": sorted(files),
                 "codes": {al: v[0] for f in files.values() if "from" in f for al, v in sorted(f["airlines"].items())}}
    os.makedirs(argv[1], exist_ok=True)
    size = 0
    for name, doc in [*files.items(), ("index", index)]:
        path = os.path.join(argv[1], name + ".json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
        size += os.path.getsize(path)
    print(f"::notice title=Flight numbers::{index['pairs']} pairs of airports, {size / 1024:.0f} KB, "
          f"{'kept from the site' if old else 'read again'}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
