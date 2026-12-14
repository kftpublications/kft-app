#!/bin/sh
# Installs the LaunchAgent that opens the Krishnamurti Foundation app at login and restarts it if it stops.
# Run as an administrator from this folder:  sudo sh install-launchagent.sh
# Optional: sudo sh install-launchagent.sh --config   also installs config.json (machine-wide settings, see README.md)
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
APP="/Applications/Krishnamurti Foundation.app"
DEST=/Library/LaunchAgents/org.kfoundation.desktop.plist
if [ "$(id -u)" != 0 ]; then echo "Run with sudo: sudo sh $0"; exit 1; fi
[ -d "$APP" ] || { echo "Install the app first: $APP not found"; exit 1; }
plutil -lint "$HERE/org.kfoundation.desktop.plist"
cp "$HERE/org.kfoundation.desktop.plist" "$DEST"
chown root:wheel "$DEST"
chmod 644 "$DEST"
xattr -dr com.apple.quarantine "$APP" 2>/dev/null || true
if [ "$1" = "--config" ]; then
  mkdir -p "/Library/Application Support/Krishnamurti Foundation"
  cp "$HERE/config.json" "/Library/Application Support/Krishnamurti Foundation/config.json"
  chown root:wheel "/Library/Application Support/Krishnamurti Foundation/config.json"
  chmod 644 "/Library/Application Support/Krishnamurti Foundation/config.json"
  echo "Installed machine-wide config.json"
fi
echo "Installed $DEST. It takes effect at the next login of the kiosk user (or restart the Mac)."
