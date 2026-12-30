#!/bin/bash
# Temporary, not to be merged: this version and main, first alone, then beside other checks
cd "$(dirname "$0")"; W=$(mktemp -d); python3 make_fixture.py $W/a >/dev/null; cp -r $W/a $W/b; git fetch -q origin main; for f in app.js index.html sw.js; do git show origin/main:site/$f > $W/b/WTD/$f; done
python3 serve.py $W/a 8901 >/dev/null 2>&1 & python3 serve.py $W/b 8902 >/dev/null 2>&1 & sleep 1
echo "== alone"; node diag.js new http://127.0.0.1:8901 45; node diag.js main http://127.0.0.1:8902 45
echo "== beside others"; for i in 1 2 3; do cp -r $W/a $W/l$i; python3 serve.py $W/l$i 891$i >/dev/null 2>&1 & done; sleep 1
timeout 100 node globe_tilt.js http://127.0.0.1:8911 $W/ >/dev/null 2>&1 & timeout 100 node one_screen.js http://127.0.0.1:8912 $W/ >/dev/null 2>&1 & timeout 100 node globe_zoom.js http://127.0.0.1:8913 >/dev/null 2>&1 &
node diag.js new http://127.0.0.1:8901 80 & node diag.js main http://127.0.0.1:8902 80 & wait %6 %7 %8 %9 %10 2>/dev/null; echo done; kill $(jobs -p) 2>/dev/null; exit 1
