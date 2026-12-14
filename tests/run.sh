#!/bin/sh
# Runs the UI tests in this sandbox (Playwright from ../kft-app-tests, headless shell with local libs). Usage: tests/run.sh [1280x800|1440x900|1920x1080]
T=/workspace/projects/5f3e7f7a-7ca5-4fad-b59d-5006382e298c/work/kft-app-tests
export PW=$T/node_modules/playwright/index.mjs
export PW_CHROME=/workspace/work/.pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux-arm64/chrome-headless-shell
export LD_LIBRARY_PATH=$T/pwlibs
VP=$1 node "$(dirname "$0")/ui.mjs"
