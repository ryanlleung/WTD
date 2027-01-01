#!/bin/bash
# Every browser check at once, each on its own copy of the synthetic site. Prints one line per check and what failed.
#   tests/offline/all.sh [work folder]      (about 90 s; needs playwright, numpy, pillow and cryptography)
cd "$(dirname "$0")" || exit 1
W=${1:-$(mktemp -d)}; mkdir -p "$W/out"; python3 make_fixture.py "$W/site" >/dev/null || exit 1
one() {   # name, port, then the script and its arguments (@ is the site's address, % its folder, + a scratch folder)
  local n=$1 port=$2; shift 2
  cp -r "$W/site" "$W/$n"; python3 serve.py "$W/$n" "$port" >/dev/null 2>&1 & local srv=$!
  # the limit is only for a check that hangs: screen takes 200 to 260 s on GitHub, over 300 on a slow machine
  sleep 1; local t=$SECONDS args=(); for a in "$@"; do a=${a//@/http://127.0.0.1:$port}; a=${a//%/$W/$n}; args+=("${a//+/$W/out/$n}"); done
  timeout 600 node "${args[@]}" >"$W/out/$n.txt" 2>&1; local rc=$?
  kill $srv; echo "$n: $([ $rc = 0 ] && echo ok || echo FAILED), $((SECONDS - t)) s"; echo $rc >"$W/out/$n.rc"
}
one refresh 8801 refresh_interrupt.js @ + & one cache 8802 cache_owner.js @ % + & one hard 8803 hard_reload.js @ % &
one here 8804 here_history.js @ + & one pick 8805 route_pick.js @ % & one track 8806 track_ask.js @ % &
one screen 8811 one_screen.js @ + & one ready 8820 ready_routes.js @ % & one accuracy 8822 accuracy.js @ % + & one winds 8823 wind_route.js @ % + & one usual 8825 usual.js @ + & one tap 8826 tap_card.js @ + &
( one clock 8808 flight_clock.js @; one alt 8809 alt_quick.js @ +; one nums 8810 flight_numbers.js @ % +; one plane 8812 aircraft.js @ % +; one wx 8813 weather_sheet.js @ % +; one pzoom 8817 profile_zoom.js @ % + ) &
one globe 8814 globe_warnings.js @ + & ( one gtilt 8816 globe_tilt.js @ +; one hours 8818 hour_labels.js @ +; one clock1 8820 one_clock.js @ +; one flight3d 8819 flight3d.js @ +; one gzoom 8815 globe_zoom.js @ ) &   # gzoom last: at the start, with everything else, its taps can wait over 30 s
wait
{ cp -r "$W/site" "$W/new"; python3 serve.py "$W/new" 8824 >/dev/null 2>&1 & new=$!; one move 8823 move.js @ http://127.0.0.1:8824 % "$W/new"; kill $new; }   # two addresses
one hands 8821 controls.js @ +   # by itself as well: many drawings of the globe and the 3D view
one big 8825 big_screen.js @      # by itself: software graphics at 4K
one weak 8807 weak_wifi.js @     # by itself: it times how fast a saved flight opens, and a crowded machine is slow for its own reasons
if grep -qv '^0$' "$W"/out/*.rc; then for f in "$W"/out/*.rc; do [ "$(cat "$f")" = 0 ] || { echo "--- $(basename "$f" .rc)"; cut -c1-600 "${f%.rc}.txt"; }; done; exit 1; fi
