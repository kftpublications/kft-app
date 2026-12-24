#!/bin/sh
# Installs the LaunchAgent that opens the Krishnamurti Foundation app at login and restarts it if it stops.
# Installs for one kiosk user by default so administrator logins (Fast User Switching) stay normal:
#   sudo sh install-launchagent.sh <kiosk-user> [--config]    (e.g. sudo sh install-launchagent.sh Centre --config)
#   sudo sh install-launchagent.sh --all-users [--config]     (system-wide /Library/LaunchAgents, runs for every user)
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
APP="/Applications/Krishnamurti Foundation.app"
PLIST_NAME="org.kfoundation.desktop.plist"
SYS_DEST="/Library/LaunchAgents/$PLIST_NAME"
KIOSK_USER=""
ALL_USERS=0
WITH_CONFIG=0

for arg in "$@"; do
  case "$arg" in
    --config) WITH_CONFIG=1 ;;
    --all-users) ALL_USERS=1 ;;
    -h|--help)
      echo "Usage: sudo sh $0 <kiosk-user> [--config]"
      echo "       sudo sh $0 --all-users [--config]"
      exit 0 ;;
    -*) echo "Unknown option: $arg" >&2; exit 1 ;;
    *)
      if [ -n "$KIOSK_USER" ]; then echo "Unexpected extra argument: $arg" >&2; exit 1; fi
      KIOSK_USER="$arg" ;;
  esac
done

if [ "$(id -u)" != 0 ]; then echo "Run with sudo: sudo sh $0 ${KIOSK_USER:-Centre}" >&2; exit 1; fi
if [ "$ALL_USERS" = 1 ] && [ -n "$KIOSK_USER" ]; then echo "Specify either a kiosk username or --all-users, not both." >&2; exit 1; fi
if [ "$ALL_USERS" = 0 ] && [ -z "$KIOSK_USER" ]; then
  echo "Pass the kiosk user name (so administrator logins are not put into kiosk mode), e.g.:" >&2
  echo "  sudo sh $0 Centre" >&2
  echo "  sudo sh $0 Centre --config" >&2
  echo "Or pass --all-users to install into /Library/LaunchAgents for every user." >&2
  exit 1
fi
[ -d "$APP" ] || { echo "Install the app first: $APP not found" >&2; exit 1; }
plutil -lint "$HERE/$PLIST_NAME"

if [ "$ALL_USERS" = 1 ]; then
  DEST="$SYS_DEST"
  cp "$HERE/$PLIST_NAME" "$DEST"
  chown root:wheel "$DEST"
  chmod 644 "$DEST"
else
  id "$KIOSK_USER" >/dev/null 2>&1 || { echo "User not found: $KIOSK_USER" >&2; exit 1; }
  HOME_DIR=$(dscl . -read "/Users/$KIOSK_USER" NFSHomeDirectory 2>/dev/null | sed -n 's/^NFSHomeDirectory: //p')
  [ -n "$HOME_DIR" ] || HOME_DIR="/Users/$KIOSK_USER"
  [ -d "$HOME_DIR" ] || { echo "Home folder not found for $KIOSK_USER: $HOME_DIR" >&2; exit 1; }
  KIOSK_GROUP=$(id -gn "$KIOSK_USER")
  mkdir -p "$HOME_DIR/Library/LaunchAgents"
  chown "$KIOSK_USER:$KIOSK_GROUP" "$HOME_DIR/Library/LaunchAgents"
  DEST="$HOME_DIR/Library/LaunchAgents/$PLIST_NAME"
  cp "$HERE/$PLIST_NAME" "$DEST"
  chown "$KIOSK_USER:$KIOSK_GROUP" "$DEST"
  chmod 644 "$DEST"
  # Remove an older system-wide copy if present so administrator logins do not also launch kiosk mode.
  if [ -f "$SYS_DEST" ]; then
    rm -f "$SYS_DEST"
    echo "Removed old system-wide $SYS_DEST (now scoped to $KIOSK_USER only)"
  fi
fi

xattr -dr com.apple.quarantine "$APP" 2>/dev/null || true
if [ "$WITH_CONFIG" = 1 ]; then
  mkdir -p "/Library/Application Support/Krishnamurti Foundation"
  cp "$HERE/config.json" "/Library/Application Support/Krishnamurti Foundation/config.json"
  chown root:wheel "/Library/Application Support/Krishnamurti Foundation/config.json"
  chmod 644 "/Library/Application Support/Krishnamurti Foundation/config.json"
  echo "Installed machine-wide config.json"
fi
echo "Installed $DEST. It takes effect at the next login of ${KIOSK_USER:-the kiosk user} (or restart the Mac)."
