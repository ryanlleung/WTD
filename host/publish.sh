#!/bin/bash
# Publishes a gathered site on Cloudflare (run by .github/workflows/forecast.yml). Only files that changed are sent.
#   CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… [WTD_HOME=https://the.address] [WATCH_TOKEN=…] host/publish.sh _site
# WTD_HOME: the site's own address, on a domain in the same Cloudflare account; without it the site is at wtd.<account>.workers.dev.
# WATCH_TOKEN: a GitHub token (this repository, Actions: read and write), so the site asks for its own refreshes (worker.mjs).
set -euo pipefail; export WRANGLER_SEND_METRICS=false
site=$(cd "$1" && pwd); cd "$(dirname "$0")"
cp _headers "$site/"
n=$(find "$site" -type f | wc -l); big=$(find "$site" -type f -size +25M)
[ "$n" -le 20000 ] && [ -z "$big" ] || { echo "::error title=Cloudflare::$n files (20,000 is the free plan's limit); over 25 MB: ${big:-none}"; exit 1; }
args=(); secrets=$(mktemp); conf=$(mktemp -p . --suffix=.json); trap 'rm -f "$secrets" "$conf"' EXIT
home=${WTD_HOME:-}; home=${home#https://}; home=${home%%/*}
if [ -n "$home" ] && [[ $home != *.workers.dev ]]; then jq '.workers_dev = false' wrangler.json >"$conf"; args+=(--domain "$home"); else cp wrangler.json "$conf"; fi
if [ -n "${WATCH_TOKEN:-}" ]; then jq -n '{GITHUB_TOKEN: env.WATCH_TOKEN}' >"$secrets"; args+=(--secrets-file "$secrets"); fi
npx --yes wrangler@4.177.0 deploy --config "$conf" --assets "$site" "${args[@]}" ${DRY:+--dry-run}
