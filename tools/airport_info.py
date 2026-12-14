"""Builds site/apinfo.json: elevation, town, country and size for the page's airports.

From OurAirports (public domain), github.com/davidmegginson/ourairports-data:
airports.csv and countries.csv. Only airports in site/airports.json are kept.

    python tools/airport_info.py [folder with the two csv files]   # downloads them when no folder is given
"""
import csv
import io
import json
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
    return len(out)


if __name__ == "__main__":
    print(build(sys.argv[1] if len(sys.argv) > 1 else None), "airports")
