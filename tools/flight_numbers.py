#!/usr/bin/env python3
"""Flight numbers by pair of airports, for the page's flight search.

    python tools/flight_numbers.py OUT_DIR [WORK/ways.json.gz]

From Virtual Radar Server's standing data (CC0, github.com/vradarserver/standing-data): which airports each airline's
numbers fly between, kept up by its users. Writes one file per first letter of the departure airport, <letter>.json:
{"airlines": {"CPA": ["CX", "Cathay Pacific"]}, "from": {"HKG": {"HND": "CPA542,548|ANA814"}}}, the airline with the most
numbers first; one per first character of the airline's two-letter code, no<character>.json, to search by number:
{"CPA": ["CX", "Cathay Pacific", "542HKGHND,543HNDHKG"]}, one entry per number and leg; and index.json, with "codes": {"CPA": "CX"} for
numbers typed as callsigns. The routes change slowly, so the published files (WTD_SITE) are taken over for a week.
Freight airlines are left out, and so are the numbers of other airlines that only freighters flew last week (WORK, from tools/all_routes.py).
"""
import csv
import io
import gzip
import json
import os
import re
import sys
import tarfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, ".."))
sys.path.insert(0, HERE)
import airport_info  # noqa: E402
import gtg_route as g  # noqa: E402

SOURCE = "https://codeload.github.com/vradarserver/standing-data/tar.gz/refs/heads/main"
CODE = 4                # raise it when the files' contents change, so the published ones aren't taken over
KEEP_S = 7 * 86400
LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
# freight airlines: nobody looks these up as passengers. Those whose name doesn't say so (CARGO_NAME), or not in every list
CARGO = set("""AAE ABD ABR ABW ABX ACP AER AHK AIH AIP AJK AJT AMF APW ATG ATN AZG AZQ BBQ BCS BDA BGA BOX CAO CFS CHG CIU CKK CKS CLX CMS CPT CSB CSQ CSS CYZ
DAE DHK DHX EIA FDX FSC FWL GEC GEL GTI GWL HGO HLF ICL IGA JDL JUS KII KMI KRE KXP KYE LHA LSI MAA MFX MNB MPH MTC MWM MXM MYU NCA NEP NGB NPT OEY PAC PHA PRX
RBU RIO RMY RUN SOO SQC SWN SWT TAY TMA TMG TNO TPA TUP TVR TWN TXC UPS UTP VDA VEC WGN WIG""".split())
CARGO_NAME = re.compile(r"cargo|\bcarga\b|freight|courier|\bDHL\b|log[ií]stic", re.I)
# types that only carry freight, but for a few airlines' passenger flights, which have numbers under 1000
FREIGHTERS = {"A124": "", "A306": "", "A30B": "", "A3ST": "", "AN12": "", "AN26": "", "B722": "", "B741": "", "B742": "", "BLCF": "", "DC10": "", "IL76": "", "MD11": "",
              "B744": "LH CA", "B748": "LH CA KE", "B77L": "AC AI EK ET PK QR"}


def freight_airline(code, name):
    return code in CARGO or bool(CARGO_NAME.search(name or ""))


def freight_number(no, types):
    """Is a number like CX2071 a freight flight? types: the aircraft it was flown with on the last days."""
    return bool(types) and all(t in FREIGHTERS and (int(no[2:]) > 999 or no[:2] not in FREIGHTERS[t].split()) for t in types)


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
    names = {a["Code"]: [a["IATA"], a["Name"]] for a in airlines if a.get("IATA") and len(a["Code"]) == 3 and not freight_airline(a["Code"], a["Name"])}   # the page reads a code as three letters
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


def without(files, gone):
    """by_pair's files without the numbers in gone ({"CX2071"})."""
    for f in files.values():
        for to in f["from"].values():
            for b, text in list(to.items()):
                left = [(p[:3], [n for n in p[3:].split(",") if f["airlines"][p[:3]][0] + n not in gone]) for p in text.split("|")]
                to[b] = "|".join(al + ",".join(nos) for al, nos in left if nos)
                if not to[b]:
                    del to[b]
    return files


def flown_as_freight(path):
    """The numbers of passenger airlines that only freighters flew last week, from what tools/all_routes.py keeps."""
    try:
        with gzip.open(path, "rt", encoding="utf-8") as f:
            ways = json.load(f)["ways"]
    except (OSError, ValueError, KeyError):
        return set()
    types = {}
    for nos in ways.values():
        for no, rows in nos.items():
            if no:
                types.setdefault(no, set()).update((r[2] or "?").split(" ")[0] for r in rows)
    return {no for no, t in types.items() if freight_number(no, t)}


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
    if len(argv) not in (2, 3):
        raise SystemExit(__doc__)
    now = int(time.time())
    old = published(os.environ.get("WTD_SITE", "").rstrip("/"), now)
    if old:
        index, files = old
    else:
        with open(os.path.join(HERE, "..", "site", "airports.json"), encoding="utf-8") as f:
            iata = airport_info.by_icao(json.load(f))
        files = by_pair(*read_tar(g.http_get(SOURCE)), iata)
        n = sum(len(to) for f in files.values() for to in f["from"].values())
        if n < 10000:
            raise SystemExit(f"only {n} pairs of airports: the source has changed")
        index = {"fetched": now, "code": CODE, "source": "Virtual Radar Server standing data (CC0)", "pairs": n, 
                 "codes": {al: v[0] for f in files.values() for al, v in sorted(f["airlines"].items())}}
    files = without({c: f for c, f in files.items() if "from" in f}, flown_as_freight(argv[2]) if len(argv) > 2 else ())    # each time, as last week changes
    files.update(by_number(files))
    index["letters"] = sorted(files)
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
