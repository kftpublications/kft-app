#!/bin/sh
# Runs the UI tests in this sandbox (Playwright from ../kft-app-tests, headless shell with local libs).
# Usage: tests/run.sh [electron|web|bench|all] [1280x800|1440x900|1920x1080]
# electron: app/ served at http://127.0.0.1:5180/ with a stub preload bridge
# web:      web/ (built first with npm run web) served under a sub-path at http://127.0.0.1:5182/kft/web-test/
T=/workspace/projects/5f3e7f7a-7ca5-4fad-b59d-5006382e298c/work/kft-app-tests
export PW="${PW:-$T/node_modules/playwright/index.mjs}"
export PW_CHROME="${PW_CHROME:-/workspace/work/.pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux-arm64/chrome-headless-shell}"
if [ -d "$T/pwlibs" ] && [ -z "$LD_LIBRARY_PATH" ]; then export LD_LIBRARY_PATH="$T/pwlibs"; fi
D=$(cd "$(dirname "$0")/.." && pwd)
WHICH=${1:-all}
node "$D/scripts/serve.mjs" 5180 app >/dev/null 2>&1 & S1=$!
node "$D/scripts/serve.mjs" 5182 web --base /kft/web-test/ >/dev/null 2>&1 & S2=$!
trap 'kill $S1 $S2 2>/dev/null' EXIT
sleep 1
RC=0
# engine guard (Electron 11 = Chromium 87 / Node 12): syntax and APIs
node "$D/tests/compat.mjs" >/dev/null || { echo "FAIL tests/compat.mjs (run: node tests/compat.mjs)"; RC=1; }
# network allowlist and config precedence
node "$D/tests/network.mjs" || RC=1
# main-process lifecycle (kiosk entry, watchdog, staff exit, crash recovery) against a stand-in for the Electron API
node "$D/tests/main-sim.mjs" || RC=1
if [ "$WHICH" = electron ] || [ "$WHICH" = all ]; then TARGET=electron VP=$2 node "$D/tests/ui.mjs" || RC=1; fi
# perf targets (boot payload, covers, data operations, transcript open, bounded cache): app/ build, once
if [ "$WHICH" = bench ] || { [ "$WHICH" = all ] && [ -z "$2" ]; }; then CHECK=1 BASE=http://127.0.0.1:5180/ node "$D/tests/bench.mjs" after || RC=1; fi
if [ "$WHICH" = web ] || [ "$WHICH" = all ]; then TARGET=web VP=$2 node "$D/tests/ui.mjs" || RC=1; fi
exit $RC
