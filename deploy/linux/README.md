# Linux PC as a kiosk (linux-x64, Electron 45)

`Krishnamurti-Foundation-<version>-linux-x64.zip` is the same app on Electron 45.7.0 for a 64-bit Intel/AMD PC, for example if an old Mac is replaced by a small PC. It starts in kiosk mode (full screen, no window controls, no DevTools, no right-click menu, staff exit Ctrl+Alt+Shift+Q, idle reset after 20 minutes) and reads `/etc/krishnamurti-foundation/config.json` (same settings as on the Mac: `deploy/macos/README.md`).

Tested setup: Debian 12 / Ubuntu 22.04 or 24.04 minimal, X11 (not Wayland), one standard user `kiosk` with automatic login. Run the steps as root (`sudo -i`).

## 1. App

```sh
apt install -y unzip libnss3 libgtk-3-0 libxss1 libasound2 libgbm1 xserver-xorg xinit openbox dnsmasq ufw   # libasound2t64 on Ubuntu 24.04
unzip Krishnamurti-Foundation-*-linux-x64.zip -d /opt
mv "/opt/Krishnamurti Foundation-linux-x64" /opt/krishnamurti-foundation
chown -R root:root /opt/krishnamurti-foundation
chmod 4755 /opt/krishnamurti-foundation/chrome-sandbox     # Chromium's sandbox helper must be setuid root; never run with --no-sandbox
mkdir -p /etc/krishnamurti-foundation && cp config.json /etc/krishnamurti-foundation/config.json
```

## 2. Kiosk user with automatic login (systemd, X11)

```sh
adduser --disabled-password --gecos "" kiosk
mkdir -p /etc/systemd/system/getty@tty1.service.d
cat > /etc/systemd/system/getty@tty1.service.d/autologin.conf <<'EOF'
[Service]
ExecStart=
ExecStart=-/sbin/agetty --autologin kiosk --noclear %I $TERM
EOF
# start X with only the app when kiosk logs in on tty1
echo '[ "$(tty)" = /dev/tty1 ] && exec startx' >> /home/kiosk/.profile
cp xinitrc /home/kiosk/.xinitrc && chown kiosk:kiosk /home/kiosk/.xinitrc /home/kiosk/.profile
systemctl set-default multi-user.target
```

`xinitrc` runs a bare X11 session with openbox and restarts the app if it ever exits. (If the PC uses a display manager such as LightDM instead, enable its autologin for `kiosk` and use `kft-kiosk.service` as a systemd user service: copy it to `/home/kiosk/.config/systemd/user/` and run `systemctl --user enable kft-kiosk` as `kiosk`.)

Staff: Ctrl+Alt+Shift+Q leaves the app (it restarts after 3 seconds); switch to a text console with Ctrl+Alt+F2 and log in as an administrator for maintenance.

## 3. Network: firewall (ufw) and DNS allowlist

ufw filters by address and port, not by host name, and YouTube/Google addresses change constantly. So: ufw allows only outgoing web and DNS traffic, and a local dnsmasq resolves only the allowlisted names (every other name fails). The app enforces the same host allowlist itself.

```sh
ufw default deny incoming
ufw default deny outgoing
ufw allow out 53                      # DNS (to the router; dnsmasq forwards allowlisted names only)
ufw allow out 443/tcp                 # https (YouTube embed, Podbean audio)
ufw allow out 443/udp                 # QUIC, used by YouTube video streams
ufw allow out 123/udp                 # time sync
ufw enable

cp dnsmasq-allowlist.conf /etc/dnsmasq.d/kft-allowlist.conf   # edit the router address in it first
systemctl disable --now systemd-resolved 2>/dev/null; echo "nameserver 127.0.0.1" > /etc/resolv.conf
systemctl enable --now dnsmasq
```

Hosts (same list as `deploy/macos/network-allowlist.md`): `www.youtube-nocookie.com`, `*.googlevideo.com`, `i.ytimg.com`, `s.ytimg.com`, `*.ggpht.com`, `www.gstatic.com`, `fonts.gstatic.com`, `youtubei.googleapis.com`, `mcdn.podbean.com` and the numbered Podbean audio servers it redirects to (`s385.podbean.com`, `s447.podbean.com`, … : `sNNN.podbean.com`); and only if `"refresh": true`: `kfoundation.org`, `kftpublications.github.io`, `feed.podbean.com`.

Check after a reboot: the app opens by itself, a Watch video and a podcast episode play, `getent hosts example.com` fails.
