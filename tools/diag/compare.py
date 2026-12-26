"""Published forecast files against NOAA's official maps over northern Europe, one day. Throwaway; not merged."""
import base64, gzip, json, sys, os, urllib.request
from datetime import datetime, timezone
sys.path.insert(0, os.getcwd())
import numpy as np
import gtg_route as G
S = "https://ryanlleung.github.io/WTD/data/"
get = lambda p: urllib.request.urlopen(urllib.request.Request(S + p, headers={"User-Agent": "wtd-check"}), timeout=60).read()
def dump(name, b):
    t = base64.b64encode(b).decode(); print("@@BEGIN", name, flush=True)
    for i in range(0, len(t), 4000): print("@@" + t[i:i + 4000])
    print("@@END", name, flush=True)
ix = get("wafs/index.json"); I = json.loads(ix); dump("wafs/index.json", ix)
W = json.loads(get("wind/index.json")); wf = ["wind/" + t["file"] for t in W.get("times", []) if isinstance(t, dict) and "file" in t]
for p in ["sigmet/latest.json", "wind/index.json", "wx/airports.json", "pirep/latest.json"] + wf:
    try: dump(p, get(p))
    except Exception as e: print(p, e)
T = I["times"]; LV = I["levels_fl"]; print("levels", LV, "keys", list(I)); print(json.dumps({k: v for k, v in T[0].items() if k != "flow"}))
lat = lambda y: np.degrees(2 * np.arctan(np.exp((1 - 2 * (y + .5) / 600) * np.arctanh(np.sin(np.radians(75.940536))))) - np.pi / 2)
lon = lambda x: -179.983902 + (x + .5) * 2 * 179.983902 / 900
ys = np.array([lat(y) for y in range(600)]); xs = np.array([lon(x) for x in range(900)]); box = np.ix_((ys > 50) & (ys < 74), (xs > -15) & (xs < 45)); Y, X = ys[(ys > 50) & (ys < 74)], xs[(xs > -15) & (xs < 45)]
for t in T:
    body = get("wafs/" + t["file"]); dump("wafs/" + t["file"], body)
    valid = G.parse_utc(t["utc"])
    raw = gzip.decompress(body); n = 600 * 900
    a = G.decode_runs(raw, n * I["planes"]).reshape(-1, 600, 900)
    run = G.parse_run(t["run"]) if isinstance(t["run"], str) else t["run"]
    off = G.fetch_wafs_levels(run, int((valid - run).total_seconds() // 3600))
    for j, fl in enumerate(LV):
        q = a[j][box]; o = None if off is None or fl not in off else np.rint(off[fl][box] * 100); k = np.unravel_index(q.argmax(), q.shape)
        same = "" if o is None else f"official max {o.max():.0f} sev {int((o >= 45).sum())}, differing pixels world {int((np.rint(off[fl] * 100) != a[j]).sum())}"
        if q.max() >= 30 or fl in (300, 340): print(f"{valid:%d %HZ} run {run:%d %HZ} FL{fl}: max {q.max()} at {Y[k[0]]:.1f}N {X[k[1]]:.1f}E, sev px {int((q >= 45).sum())}, mod+ px {int((q >= 20).sum())} | {same}", flush=True)
