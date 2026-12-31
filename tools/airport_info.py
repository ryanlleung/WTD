"""Builds site/apinfo.json (elevation, town, country and size) and site/rwgeo.json (where each
runway lies, for the airports card's diagram) for the page's airports.

From OurAirports (public domain), github.com/davidmegginson/ourairports-data:
airports.csv, countries.csv and runways.csv. Only airports in site/airports.json are kept.

    python tools/airport_info.py [folder with the two csv files]   # downloads them when no folder is given
"""
import csv
import io
import json
import math
import os
import sys
import urllib.request

BASE = "https://raw.githubusercontent.com/davidmegginson/ourairports-data/main/"
HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SIZE = {"large_airport": "L", "medium_airport": "M", "small_airport": "S"}


def rows(name, folder):
    if folder:
        with open(os.path.join(folder, name), encoding="utf-8") as f:
            return list(csv.DictReader(f))
    with urllib.request.urlopen(BASE + name, timeout=60) as r:
        return list(csv.DictReader(io.StringIO(r.read().decode("utf-8"))))


def update(folder=None):
    """Brings site/airports.json, a list made years ago, up to date for the airports airlines fly to: where they are now
    (Kunming, Nouakchott and some 70 others moved), their ICAO code (Uzbekistan's are new; the old one goes to "was", as flight
    lists still have it), codes given to another airport since, and new airports. Needs timezonefinder."""
    from timezonefinder import TimezoneFinder
    path, zone = os.path.join(HERE, "site", "airports.json"), TimezoneFinder()
    with open(path, encoding="utf-8") as f:
        doc = json.load(f)
    now, rank = {}, {"small_airport": 0, "medium_airport": 1, "large_airport": 2}
    for a in rows("airports.csv", folder):
        code = (a.get("iata_code") or "").strip()
        if len(code) == 3 and a["scheduled_service"] == "yes" and a["type"] in rank and (code not in now or rank[now[code]["type"]] < rank[a["type"]]):
            now[code] = a
    was, taken, count = doc.get("was", {}), {a[1] for a in doc["airports"]}, {"moved": 0, "new codes": 0, "added": 0}

    def tz(lat, lon):
        name = zone.timezone_at(lat=lat, lng=lon)
        if name not in doc["tz"]:
            doc["tz"].append(name)
        return doc["tz"].index(name)

    def icao(a):
        return next((x for x in (a.get("icao_code"), a.get("gps_code"), a["ident"]) if x and len(x) == 4 and x.isalpha()), "")
    have = {a[0]: a for a in doc["airports"]}
    for code, a in sorted(now.items()):
        lat, lon, new, old = round(float(a["latitude_deg"]), 3), round(float(a["longitude_deg"]), 3), icao(a), have.get(code)
        km = 111 * math.hypot(lat - old[3], ((lon - old[4] + 180) % 360 - 180) * math.cos(math.radians(lat))) if old else 1e9
        if old and km > 60 and a["ident"] != old[1]:
            if a["type"] == "small_airport":
                continue                   # its code is another field's in one of the two lists: left as it is
            was.pop(old[1], None)
        if not old or km > 60 and a["ident"] != old[1]:
            row = [code, new, (a.get("municipality") or a["name"]).split(" (")[0].split(",")[0], lat, lon, tz(lat, lon)]
            if old:
                old[:] = row
            else:
                doc["airports"].append(row)
            count["added"] += 1
            continue
        if km > 1:
            old[3], old[4] = lat, lon
            count["moved"] += km > 3
        if new and new != old[1] and new not in taken:
            if old[1]:
                was[old[1]] = code
            old[1] = new
            count["new codes"] += 1
    names = {a[1] for a in doc["airports"]}
    for code, a in now.items():            # and the codes OurAirports knows it by besides
        was.update({x: code for x in (a.get("icao_code"), a.get("gps_code"), a["ident"]) if x and len(x) == 4 and x.isalpha() and x not in names})
    doc["airports"].sort(key=lambda a: a[0])
    doc = {k: v for k, v in doc.items() if k not in ("quiet", "was", "airports")} | {"was": dict(sorted(was.items())), "quiet": doc.get("quiet", ""), "airports": doc["airports"]}
    doc["source"] = "github.com/mwgg/Airports (MIT licence), OurAirports (public domain)"
    with open(path, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
    return count


def quiet(folder=None):
    """Marks the airports no airline flies to (air bases, airfields, closed ones) in site/airports.json as "quiet", a string
    of codes: the page's flight search leaves them out unless the exact code is typed."""
    path = os.path.join(HERE, "site", "airports.json")
    with open(path, encoding="utf-8") as f:
        doc = json.load(f)
    flown = {(a.get("iata_code") or "").strip() for a in rows("airports.csv", folder) if a["scheduled_service"] == "yes"}
    codes = sorted({a[0] for a in doc["airports"]} - flown)
    if len(codes) > 0.7 * len(doc["airports"]):
        raise SystemExit(f"{len(codes)} airports without airline flights can't be right")
    doc = {k: v for k, v in doc.items() if k not in ("quiet", "airports")} | {"quiet": " ".join(codes), "airports": doc["airports"]}
    with open(path, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
    return len(codes)


# airlines' airports that site/airports.json names after the district or village they stand in, or misspells: the city they serve
TOWN = dict(x.split(" ", 1) for x in """ACH St. Gallen|BFN Bloemfontein|BEG Belgrade|BJX Leon|BKO Bamako|BVC Boa Vista|CEB Cebu|CGY Cagayan de Oro|CHQ Chania
CNN Kannur|COV Adana|CTS Sapporo|CVG Cincinnati|DLU Dali|DRP Legazpi|DSS Dakar|ENU Enugu|ESM Esmeraldas|EZE Buenos Aires|GOI Goa|GOX Goa
HYN Taizhou|IAD Washington|IBR Ibaraki|IEG Zielona Gora|IST Istanbul|JHB Johor Bahru|JYV Jyvaskyla|KCZ Kochi|KRS Kristiansand|LCA Larnaca
LCG A Coruna|MCY Sunshine Coast|MDE Medellin|MFM Macau|MLA Malta|NAG Nagpur|NAT Natal|NGO Nagoya|NLU Mexico City|NTL Newcastle|NYT Naypyidaw
OGZ Vladikavkaz|OVD Asturias|PBM Paramaribo|PDG Padang|PPK Petropavl|PQC Phu Quoc|PTY Panama City|PXO Porto Santo|RIY Mukalla|RMU Murcia
SAG Shirdi|SAL San Salvador|SAP San Pedro Sula|SHO Manzini|SID Sal|SPX Cairo|SUV Suva|SVD Kingstown|SZB Kuala Lumpur|SZY Olsztyn|SZZ Szczecin
TAG Bohol|TER Terceira|TRF Sandefjord|UPG Makassar|USM Ko Samui|VIT Vitoria-Gasteiz|VOL Volos|WTB Toowoomba|WXN Wanzhou|XFN Xiangyang
XIY Xi'an|XRY Jerez de la Frontera|YHU Montreal|ZIA Moscow|ZNZ Zanzibar""".replace("\n", "|").split("|"))


def towns():
    """Puts the names in TOWN into site/airports.json."""
    path = os.path.join(HERE, "site", "airports.json")
    with open(path, encoding="utf-8") as f:
        doc = json.load(f)
    for a in doc["airports"]:
        a[2] = TOWN.get(a[0], a[2])
    with open(path, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
    return len(TOWN)


def by_icao(doc):
    """{ICAO code: IATA code} of site/airports.json, with the codes airports had before."""
    return {**doc.get("was", {}), **{a[1]: a[0] for a in doc["airports"] if a[1]}}


def build(folder=None):
    have = {a[0] for a in json.load(open(os.path.join(HERE, "site", "airports.json")))["airports"]}
    countries = {c["code"]: c["name"] for c in rows("countries.csv", folder)}
    out, rank = {}, {"L": 0, "M": 1, "S": 2}
    for a in rows("airports.csv", folder):
        code = (a.get("iata_code") or "").strip()
        if code not in have or a["type"] not in SIZE:
            continue
        elev = int(float(a["elevation_ft"])) if a.get("elevation_ft") else None
        row = [elev, a.get("municipality") or "", countries.get(a["iso_country"], a["iso_country"]), SIZE[a["type"]]]
        if code in out and rank[out[code][3]] <= rank[row[3]]:
            continue                       # two places with one code: keep the larger
        out[code] = row
    doc = {"source": "OurAirports airports.csv and countries.csv (public domain)",
           "note": "IATA code: [elevation ft, town, country, size L/M/S]", "airports": dict(sorted(out.items()))}
    with open(os.path.join(HERE, "site", "apinfo.json"), "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
    # runways with both ends placed, 3,000 ft or longer, open: ends in metres east and north of the middle of them all
    ident = {}
    for a in rows("airports.csv", folder):
        code = (a.get("iata_code") or "").strip()
        if code in out and a["type"] in SIZE:
            ident[a["ident"]] = code
    by = {}
    for r in rows("runways.csv", folder):
        code = ident.get(r["airport_ident"])
        if not code or r.get("closed") == "1":
            continue
        try:
            la1, lo1, la2, lo2 = (float(r[k]) for k in ("le_latitude_deg", "le_longitude_deg", "he_latitude_deg", "he_longitude_deg"))
            length = float(r["length_ft"] or 0)
        except ValueError:
            continue
        if length < 3000:
            continue
        width = int(float(r["width_ft"])) if r.get("width_ft") else 150
        by.setdefault(code, []).append([r["le_ident"], r["he_ident"], la1, lo1, la2, lo2, width])
    geo, origin = {}, {}
    for code, rs in by.items():
        lat0 = sum(x[2] + x[4] for x in rs) / (2 * len(rs)); lon0 = sum(x[3] + x[5] for x in rs) / (2 * len(rs))
        k = math.cos(math.radians(lat0)) * 111320
        m = lambda la, lo: [round((lo - lon0) * k), round((la - lat0) * 110574)]
        geo[code] = [[x[0], x[1], *m(x[2], x[3]), *m(x[4], x[5]), x[6]] for x in rs]
        origin[code] = [round(lat0, 4), round(lon0, 4)]
    doc = {"source": "OurAirports runways.csv (public domain), open runways of 3,000 ft or longer with both ends placed",
           "note": "runways: IATA code: [[low end, high end, x1, y1, x2, y2 (metres east and north of the middle of all ends), width ft]]; origin: that middle [lat, lon]",
           "runways": dict(sorted(geo.items())),
           "origin": dict(sorted(origin.items()))}
    with open(os.path.join(HERE, "site", "rwgeo.json"), "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
    return len(out), len(geo)


if __name__ == "__main__":
    print("airports:", update(sys.argv[1] if len(sys.argv) > 1 else None))
    print("towns put right:", towns())
    print("airports without airline flights:", quiet(sys.argv[1] if len(sys.argv) > 1 else None))
    print("airports, with placed runways:", *build(sys.argv[1] if len(sys.argv) > 1 else None))
