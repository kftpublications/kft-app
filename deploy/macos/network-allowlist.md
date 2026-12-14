# Network allowlist for the video-room computers

The app lets only these requests through (Electron `session.webRequest.onBeforeRequest`, `src/main/network.cjs`); everything else is cancelled inside the app. Configure the Centre's router/firewall the same way for the video-room Macs: allow these hosts on **TCP 443** (and **UDP 443** for QUIC, which YouTube streams use when allowed), plus DNS and time sync, and block the rest.

## Always (streaming)

| Host | Why |
|---|---|
| `www.youtube-nocookie.com` | the YouTube embedded player (the only page allowed in a frame: `https://www.youtube-nocookie.com/embed/<video id>`) |
| `*.googlevideo.com` | the video streams (`rr1---sn-….googlevideo.com`) |
| `i.ytimg.com` | thumbnails and player images |
| `s.ytimg.com` | player static files |
| `*.ggpht.com` | channel images in the player (`yt3.ggpht.com`) |
| `www.gstatic.com` | player static files |
| `fonts.gstatic.com` | the player's font |
| `youtubei.googleapis.com` | the player's playback API |
| `mcdn.podbean.com` | podcast audio (the feed's MP3 links) |
| `s<NNN>.podbean.com` (e.g. `s367`, `s385`, `s387`, `s394`, `s423`, `s447`) | Podbean audio servers: `mcdn.podbean.com` redirects each episode to one of these numbered hosts (checked 14 Dec 2026). On a router that cannot match patterns, allow `*.podbean.com`. |

Status of this list: built from the review brief and checked for Podbean (redirects followed for several episodes). **The YouTube part must be confirmed on a real Mac running Electron 11** (deploy/macos/README.md, section 6): with the router locked down, play a Watch video, a Topic video and an audio talk; if a video does not start, look in the router log for the blocked host and add it here and to `STREAMING_HOSTS` / `STREAMING_PATTERNS` in `src/main/network.cjs` only if it belongs to YouTube's embedded player. Hosts the player also contacts but does not need for playback (ads and logging such as `googleads.g.doubleclick.net`, `static.doubleclick.net`, `play.google.com/log`, `www.youtube.com/api/stats`) are deliberately blocked.

## Only when the startup refresh is on

With `"refresh": true` in config.json the app (main process only, never the page) also contacts the library sources at startup:

| Host | Why |
|---|---|
| `kfoundation.org`, `www.kfoundation.org` | WordPress REST API (pages, transcripts), Topics/Articles/Quotes pages |
| `kftpublications.github.io` | the published library data (videos, podcasts, archive) |
| `feed.podbean.com` | the two podcast RSS feeds |

On Macs whose router allows only the streaming hosts, set `"refresh": false`; the app then never tries, and shows no error when the sources are unreachable.

## Never

No other host is contacted: no analytics, no fonts or scripts from the web (fonts are bundled), no update server. The app never opens a browser or a new window, and the window can only show the app's own pages.
