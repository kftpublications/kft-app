// Network allowlist for the desktop app (Electron 11 and Electron 45). CommonJS, Node 12 APIs only.
// The renderer may load only the app's own files (app://kft/) and what the YouTube embedded player and Podbean audio need.
// Keep this list identical to deploy/macos/network-allowlist.md (router/firewall) and deploy/linux/dnsmasq-allowlist.conf.
'use strict';

// exact host names
const STREAMING_HOSTS = [
  'www.youtube-nocookie.com', // the embedded player (iframe) and its scripts
  'i.ytimg.com', // video thumbnails and player images
  's.ytimg.com', // player static files
  'www.gstatic.com', // player static files (e.g. cast/base scripts)
  'fonts.gstatic.com', // the player's Roboto font
  'youtubei.googleapis.com', // the player's playback API
  'mcdn.podbean.com', // podcast audio (redirects to sNNN.podbean.com)
];
// host name patterns (sub-domains)
const STREAMING_PATTERNS = [
  /^[a-z0-9-]+\.googlevideo\.com$/, // video streams (rrN---sn-xxxx.googlevideo.com)
  /^[a-z0-9-]+\.ggpht\.com$/, // channel avatars in the player (yt3.ggpht.com)
  /^s\d+\.podbean\.com$/, // Podbean audio servers that mcdn.podbean.com redirects to (verified 14 Dec 2026: s367, s385, s387, s394, s423, s447 …)
];
// The only page that may be loaded into a frame: the youtube-nocookie embed of one video.
const EMBED_RE = /^https:\/\/www\.youtube-nocookie\.com\/embed\/[\w-]{11}(\?[^#]*)?$/;

function streamingHost(host) {
  return STREAMING_HOSTS.indexOf(host) >= 0 || STREAMING_PATTERNS.some((re) => re.test(host));
}

// decide one request. d: Electron webRequest details ({ url, resourceType, webContentsId }). opts: { dataHosts: Set|null, kiosk }
function allowRequest(d, opts) {
  let u;
  try { u = new URL(d.url); } catch (e) { return false; }
  const type = d.resourceType;
  if (u.protocol === 'app:') return u.host === 'kft';
  if (u.protocol === 'data:' || u.protocol === 'blob:') return type !== 'mainFrame' && type !== 'subFrame';
  if (u.protocol === 'devtools:' || u.protocol === 'chrome-devtools:') return !opts.kiosk;
  if (u.protocol !== 'https:') return false;
  if (type === 'mainFrame') return false; // the window only ever shows app://kft/
  if (type === 'subFrame') return EMBED_RE.test(u.href); // frames: only a youtube-nocookie embed, never watch/channel/login pages
  if (streamingHost(u.hostname)) return true;
  // the startup library refresh runs in the main process (no web contents) and only when enabled in config
  const fromMain = d.webContentsId == null && !d.webContents;
  if (fromMain && opts.dataHosts && opts.dataHosts.has(u.hostname)) return true;
  return false;
}

module.exports = { STREAMING_HOSTS, STREAMING_PATTERNS, EMBED_RE, streamingHost, allowRequest };
