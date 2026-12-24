# Backup: kiosk web build in a kiosk browser (e.g. on the OS X 10.10 Yosemite Mac)

The main route for every video-room Mac, including Yosemite and Sierra, is the Electron 11 app (`README.md`). Use this backup only if the app does not work on a Mac (for example if YouTube playback fails in Electron 11 there): the same UI as a **locked-down web build**, served by a tiny web server on the Mac itself (`127.0.0.1` only, not reachable from the network) and shown in a kiosk browser.

What is the same as the app: all sections, search, Topics, the bundled library (works without internet), the idle reset to Home after 20 minutes, no external links, no analytics. What differs: no startup refresh (the build is a snapshot; update it when a new app version is released), and the browser's own kiosk mode does the locking (no Electron allowlist), so the router allowlist (`network-allowlist.md`) matters more on this Mac.

## 1. Kiosk browser

Install one of these community builds for old macOS (they still get security fixes; Safari 10 on Yosemite is too old for the app):

- **Chromium Legacy** (Chromium for OS X 10.7–10.10, github.com/blueboxd/chromium-legacy): drag Chromium.app into /Applications. Recommended: the LaunchAgent below is written for it.
- **Firefox Dynasty** (Firefox for old macOS, github.com/i3roly/firefox-dynasty): if you use it, change the browser LaunchAgent's ProgramArguments to `/Applications/Firefox.app/Contents/MacOS/firefox --kiosk http://127.0.0.1:8080/` and set its start page to the same address.

Test once by hand that a YouTube video plays in it from `http://127.0.0.1:8080/` (run the server first, step 2).

## 2. Files and the local server

As the administrator:

```sh
sudo mkdir -p "/Library/Application Support/Krishnamurti Foundation"
sudo cp -R web "/Library/Application Support/Krishnamurti Foundation/web"        # the kiosk web build (npm run web), e.g. from the release
sudo cp yosemite/kft-kiosk-server.py "/Library/Application Support/Krishnamurti Foundation/"
python "/Library/Application Support/Krishnamurti Foundation/kft-kiosk-server.py" "/Library/Application Support/Krishnamurti Foundation/web"   # test: open http://127.0.0.1:8080/ ; Ctrl+C to stop
```

`kft-kiosk-server.py` uses only the Python 2.7 that comes with Yosemite (it also runs on Python 3). It listens on 127.0.0.1:8080, refuses paths outside the web folder and supports the byte-range requests the reader uses.

## 3. Start both at login (LaunchAgents)

Install the local server system-wide and the kiosk browser only for the `Centre` user (so logging in as an administrator via Fast User Switching stays normal):

```sh
cd yosemite
sudo cp org.kfoundation.kiosk-server.plist /Library/LaunchAgents/
sudo chown root:wheel /Library/LaunchAgents/org.kfoundation.kiosk-server.plist
sudo chmod 644 /Library/LaunchAgents/org.kfoundation.kiosk-server.plist

sudo mkdir -p /Users/Centre/Library/LaunchAgents
sudo cp org.kfoundation.kiosk-browser.plist /Users/Centre/Library/LaunchAgents/
sudo chown Centre:staff /Users/Centre/Library/LaunchAgents /Users/Centre/Library/LaunchAgents/org.kfoundation.kiosk-browser.plist
sudo chmod 644 /Users/Centre/Library/LaunchAgents/org.kfoundation.kiosk-browser.plist
```

Both have `RunAtLoad` and `KeepAlive`, so with the standard `Centre` user and automatic login (`README.md`, section 1) the browser opens full screen on the app at power-on and comes back if it is closed. Chromium's `--kiosk` hides the address bar and tabs; Cmd+Q still quits it, but KeepAlive reopens it within 10 seconds. Limit the `Centre` user to Chromium with Parental Controls (README section 4) so nothing else can be opened.

To leave for maintenance: log in as the administrator with Fast User Switching, or `sudo launchctl bootout gui/$(id -u Centre) /Users/Centre/Library/LaunchAgents/org.kfoundation.kiosk-browser.plist` (and `sudo launchctl unload /Library/LaunchAgents/org.kfoundation.kiosk-server.plist`).

## 4. Updating

Replace `/Library/Application Support/Krishnamurti Foundation/web` with the new web build and restart the Mac.
