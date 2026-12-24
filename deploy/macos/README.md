# Video-room Macs: kiosk setup (staff guide)

The Centre's video-room Macs run the app as a kiosk: it opens full screen when the Mac is switched on, visitors cannot quit or leave it, and after 20 idle minutes (never while something is playing) it returns to Home and forgets the visitor's session.

| Mac | What to install |
|---|---|
| macOS 10.13 High Sierra (x2), 10.12 Sierra (x1), OS X 10.10 Yosemite (x1) | the same `Krishnamurti-Foundation-<version>-mac-x64.zip` (Electron 11.5.0, Chromium 87; runs on 10.10 and later) |
| backup, only if the app does not work on a Mac | the kiosk web build in a kiosk browser, see `YOSEMITE.md` |

**Test the Yosemite Mac and the Sierra Mac completely before setting up the others** (see the last section): the YouTube embedded player can only be checked live in Electron 11 on the real machines. Chromium 87 gets no security fixes; that is why the kiosk lockdown and the network allowlist (inside the app and on the router) matter.

## 1. A standard user with automatic login

1. Log in with an administrator account. System Preferences > Users & Groups > unlock > **+**: account type **Standard**, name e.g. `Centre`, a password you keep with the staff.
2. Users & Groups > **Login Options** > **Automatic login: Centre**. (Automatic login is not available while FileVault is on. On these Macs leave FileVault off, or accept that someone must type the password after each power-on.)
3. Keep the administrator account for staff only. Do all setup steps below as the administrator.
4. Energy Saver: "Prevent computer from sleeping automatically when the display is off" on; display sleep as you like (the app keeps the display awake only while a video plays). Optionally Schedule > "Start up or wake" every morning.
5. As the `Centre` user: System Preferences > Notifications: Do Not Disturb all day; App Store: turn off automatic update prompts (updates are done by staff).

## 2. Install the app

1. Copy `Krishnamurti-Foundation-<version>-mac-x64.zip` to the Mac (all four video-room Macs use this one), double-click it, drag **Krishnamurti Foundation.app** into **/Applications**.
2. In Terminal (as the administrator): `sudo xattr -dr com.apple.quarantine "/Applications/Krishnamurti Foundation.app"`
3. Open it once from Applications to check it starts (Control-click > Open > Open if it was not cleared in step 2).

## 3. Start on power-on and restart if closed (LaunchAgent)

From this folder, as the administrator (replace `Centre` with your kiosk user's short account name):

```sh
sudo sh install-launchagent.sh Centre            # copies org.kfoundation.desktop.plist to /Users/Centre/Library/LaunchAgents
sudo sh install-launchagent.sh Centre --config   # the same, plus machine-wide config.json (below)
```

`org.kfoundation.desktop.plist` has `RunAtLoad = true` (opens at login, so with automatic login: at power-on) and `KeepAlive = true` (macOS starts the app again within 10 seconds if it stops or crashes). Installing it in `Centre`'s own `LaunchAgents` folder ensures it starts **only** for `Centre` and never puts the administrator account into kiosk mode during Fast User Switching. (Pass `--all-users` only if you want it in `/Library/LaunchAgents` for every account.)

### Settings (config.json)

The app reads `/Library/Application Support/Krishnamurti Foundation/config.json` (only an administrator can change it):

```json
{ "kiosk": true, "refresh": false, "idleMinutes": 20 }
```

- `kiosk` (default `true`): full screen, Dock and menu bar hidden, Cmd+Tab and the Force Quit window disabled (Electron's macOS kiosk presentation options), no Quit / Close / Hide / Minimize / Reload, no DevTools, no right-click menu.
- `refresh` (default `true`): at startup the app checks kfoundation.org, the Podbean feeds and the published library for new items. Set it to `false` on Macs whose router only allows the streaming hosts (section 5), so the app never tries.
- `idleMinutes` (default `20`): idle time before the app returns to Home and clears the session (search text, the open audio player, listening positions, any open video).
- `hardwareAcceleration` (default off on these Macs): the Electron 11 build renders in software to avoid Chromium 87's black-screen GPU failures on old Macs. Set it to `true` only if video is too slow and the screen stays fine.

For development run the app with `--windowed` (normal window, menus, DevTools): `"/Applications/Krishnamurti Foundation.app/Contents/MacOS/Krishnamurti Foundation" --windowed`.

### Staff: leaving the app

Press **Cmd+Option+Shift+E**. Because of `KeepAlive`, macOS opens the app again after about 10 seconds. To work on the Mac:

- use **Fast User Switching** (enable it in Users & Groups > Login Options; press Cmd+Option+Shift+E, then pick the administrator from the menu-bar user menu within 10 seconds), or log in remotely (Screen Sharing / SSH) as the administrator, or
- stop it for this session as the administrator: `sudo launchctl bootout gui/$(id -u Centre) /Users/Centre/Library/LaunchAgents/org.kfoundation.desktop.plist` (it starts again at the next login), or
- if you prefer that the staff exit stays closed until the next login, change `KeepAlive` in the plist to `<dict><key>SuccessfulExit</key><false/></dict>` (restart only after a crash).

Shut down or restart with the power button menu (hold the power button) or remotely; the kiosk never blocks a system shutdown.

## 4. Allow only this app (optional, recommended)

- **OS X 10.10 to macOS 10.14**: System Preferences > **Parental Controls** > `Centre` > Apps > **Limit Applications** and allow only Krishnamurti Foundation. (Screen Time replaces Parental Controls from macOS 10.15.)
- **MDM** (if the Centre uses one, e.g. Jamf, Mosyle, Apple Business Manager): a restrictions profile (`com.apple.applicationaccess.new` "allow only these apps" with bundle id `org.kfoundation.desktop`), plus disabled App Store / Software Update prompts for the `Centre` user.

## 5. Router / firewall allowlist

The app itself only lets requests through to its bundled files and the streaming hosts (an allowlist inside the app). On the router, allow the same hosts for the video-room Macs and block everything else. The exact list is in `network-allowlist.md` in this folder.

## 6. Test on the real Macs (before rolling out)

Do this on the Yosemite Mac and the Sierra Mac first, then one High Sierra Mac. These can only be checked on the real machines with Electron 11:

1. The app starts full screen; the Dock and menu bar stay hidden; Cmd+Tab, Cmd+Q, Cmd+W, Cmd+H, Cmd+M and Cmd+Option+Esc do nothing; right-click shows no menu.
2. **YouTube playback**: Watch > Full-length videos > any video > Play; a Topic page video; a Listen > Audio talks item. Each must play (no "Video unavailable" / error 153), go full screen and back.
3. Click the YouTube logo, the video title and the "Watch on YouTube"/"More videos" parts of the player: nothing may open (no browser, no navigation inside the player).
4. Let one short video play to the end: the player must return to the poster image (no YouTube end-screen suggestions).
5. A podcast episode plays (Listen > Urgency of Change > Play latest episode).
6. Leave the app untouched for 20 minutes (or set `idleMinutes` to 1 for the test): it returns to Home, the search box is empty and the audio player is closed. While a video or episode is playing it must **not** reset.
7. With the router allowlist active (section 5): videos, thumbnails and podcasts still work. If anything fails, note the host in the router log and add it to `network-allowlist.md` (and to `STREAMING_HOSTS` in `src/main/network.cjs`) only if it is a YouTube or Podbean streaming host.
8. Cmd+Option+Shift+E leaves the app; it reopens about 10 seconds later. Restart the Mac: the app opens by itself after automatic login.
