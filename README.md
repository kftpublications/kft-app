# Krishnamurti Foundation — desktop app for macOS

A desktop app for the Krishnamurti Centre's Mac computers. It is a separate codebase from the KFT phone app (it shares no files with it) and is meant to live on the `desktop-mac` branch of `kftpublications/kft-app`.

Sections: **Home**, **Topics**, **Watch** (Extracts, Full-length videos, Documentaries, Subtitles), **Listen** (audio-only YouTube talks, Urgency of Change, The Krishnamurti Collection), **Read** (Articles, Transcripts, Book extracts, Quotes), plus a search across everything. Home starts with the section tiles (no visible heading or introduction; a visually hidden h1 "Home" keeps the page's heading and the title "Home · Krishnamurti Foundation"), followed by Latest videos, Latest podcast episodes, Key Topics and Articles. Home has no daily quote, no Instagram and no "Continue" section: the app is for the Centre's shared Macs, so it keeps no viewing history (an old `kft.recent.v1` history left by earlier versions is cleared on startup).

Everything comes from public sources; nothing is written by hand into the app:

| Section | Source |
|---|---|
| Topics | kfoundation.org/topics/ (Key Topics and the Index of Topics), each link resolved to the item in the app |
| Watch, Listen (audio talks) | the published KFT app library at kftpublications.github.io/kft-app/data/ (YouTube channel RSS + the kfoundation.org media archive with its format labels, genres and caption languages) |
| Listen (podcasts) | the published podcast JSON plus the Podbean RSS feeds (newer episodes are added from RSS) |
| Read | kfoundation.org WordPress REST API (`pages`, `kft_transcript`), kfoundation.org/articles/ and /quotes/ |

How the Watch sub-sections are decided:
- **Extracts**: archive format label "Video extract" (plus YouTube Shorts and the earlier channel rules of the phone app's library). Not here: the Urgency of Change podcast uploads (they link to their episode in Listen) and The Real Revolution (4K). Extracts the Topics index labels AUDIO, and "(Audio)" archive items, carry an "Audio extract" badge.
- **Full-length videos**: format label "Full video", plus the eight 2025 uploads of *The Real Revolution (4K)* (the 1966 film series; linked to the original uploads and the `the-real-revolution-part-1`…`8` transcripts). Items labelled "Full audio" are audio-only and appear under Listen instead. Sorted by recording date (newest first) by default, with "Recently uploaded" as an option; the 1995/1997 compilations (genre Extracts) show "Released" instead of "Recorded" and have no recording date for sorting.
- **Documentaries**: full videos in the kfoundation.org archive genre **Film** (`kft_media_genre` 32). The site has no "documentary" category, so this is the closest label it provides.
- **Subtitles**: videos whose kfoundation.org media page lists caption languages (the page's `kftSubtitlesConfig` languages). Filter by language in the app. Regional codes are merged (en-GB→en, zh-CN→zh, nl-NL→nl, iw→he; Serbian Cyrillic and Latin stay separate). Subtitled audio talks are filtered in Listen > Audio talks (Subtitles menu).

Data clean-up done by the builder (`src/shared/build-lib.cjs`, lookups in `src/shared/curation.cjs`): archive titles preferred over truncated YouTube titles; place spellings unified; Topic videos missing from the library added with their Topics index titles when YouTube oEmbed confirms they play (checked 14 Dec 2026); hidden or non-embeddable videos left out of Topic pages; Topic items the app does not hold are plain rows, never links; transcript pages duplicating a `kft_transcript` entry removed; transcripts without an archive recording date get one only from the date or year printed in their kfoundation.org title, source line or slug (Read > Transcripts sorts newest recording first; undated ones would follow, by title).

## Which build for which computer

The Centre's video-room Macs are all Intel (x64): two on macOS 10.13 High Sierra, one on 10.12 Sierra and one on OS X 10.10 Yosemite. **The main route for all four is one Electron 11 build.** `package.json` (`kft.targets`) builds:

| Zip | Electron | Runs on |
|---|---|---|
| `Krishnamurti-Foundation-<version>-mac-x64.zip` | **11.5.0** (Chromium 87, Node 12.18) | every video-room Mac: Intel, OS X 10.10 Yosemite or later (`LSMinimumSystemVersion` 10.10). Electron 11 / Chromium 87 is the last release line that supports 10.10. |
| `Krishnamurti-Foundation-<version>-mac-arm64.zip` | 11.5.0 | Apple silicon Macs; same code, not needed for the video room |
| `Krishnamurti-Foundation-<version>-linux-x64.zip` | 45.7.0 | backup: a Linux PC as a kiosk, see `deploy/linux/` |
| kiosk web build + local server | — | backup for a Mac where the app does not work: `deploy/macos/YOSEMITE.md` (`scripts/serve.mjs --kiosk`, or the Python server built into OS X) |

**Security note.** Chromium 87 (Electron 11, 2020) gets no security fixes any more. That is accepted here because the app is locked down: kiosk mode (no browser, no other apps, no address bar, no DevTools), no remote code (the UI is bundled), a sandboxed renderer with no Node access, no external links, and a network allowlist inside the app (only the YouTube embed and Podbean audio hosts, `src/main/network.cjs`) that should be repeated on the router (`deploy/macos/network-allowlist.md`). Keep these Macs on the Centre network for this use only.

**Before rolling out: test YouTube playback live in Electron 11 on the Yosemite Mac and on the Sierra Mac** (and one High Sierra Mac): play a Watch video, a Topic page video and a Listen audio talk; let one run to the end and check that it returns to the poster. The embedded player, its network hosts and its end-of-video messages can only be checked on the real machines; see "Test on the real Macs" in `deploy/macos/README.md`.

Code rules for the old engines: the renderer must run on Chromium 87 and the main process on Electron 11's Node 12 (CommonJS, `registerBufferProtocol`, `net.request`, the `new-window` event; no `protocol.handle`, `net.fetch`, `Array.prototype.at`, `Object.hasOwn`, `structuredClone`, CSS `:has()`/`:is()`/nesting/`aspect-ratio`, top-level await). `scripts/stage.mjs` lowers the code with esbuild (renderer `chrome87`, main bundle `node12`) for the packaged app and the web build, and `tests/compat.mjs` fails on syntax or APIs those engines lack. The same main-process code runs on Electron 45 for Linux (feature-detected where the APIs differ).

## Install on a Mac (unsigned build)

1. Download the zip: `…-mac-x64.zip` for Intel Macs (all video-room Macs), `…-mac-arm64.zip` for Apple silicon. (Apple menu > About This Mac: "Processor Intel…" means x64, "Chip Apple M…" means arm64.) The x64 app runs on OS X 10.10 Yosemite or later.
2. Double-click the zip. Drag **Krishnamurti Foundation.app** into **Applications**.
3. Remove the "downloaded from the internet" flag. Open **Terminal** (Applications > Utilities > Terminal) and run:

   ```sh
   xattr -dr com.apple.quarantine "/Applications/Krishnamurti Foundation.app"
   ```

   On Apple silicon Macs also give the app a local ad-hoc signature (Intel Macs do not need this):

   ```sh
   codesign --force --deep --sign - "/Applications/Krishnamurti Foundation.app"
   ```

   `codesign` comes with macOS. If Terminal offers to install the command line developer tools, click **Install** (free, from Apple), then run the line again.
4. Open the app once by hand:
   - **OS X 10.10 Yosemite to macOS 14 Sonoma**: Control-click (or right-click) the app in Applications > **Open** > **Open**. This is needed only if step 3 was skipped.
   - **macOS 15 Sequoia and later**: Control-click > Open no longer bypasses Gatekeeper. Open the app, dismiss the warning, then go to **System Settings > Privacy & Security**, scroll to the message about "Krishnamurti Foundation", click **Open Anyway** and confirm with an administrator password. (Or use the `xattr -dr com.apple.quarantine` line from step 3, which avoids the warning.)

Steps 3 and 4 are needed once per Mac, and again after installing a new version. For the Centre's video room, follow `deploy/macos/README.md` afterwards (kiosk user, start on power-on, network allowlist).

If it does not open, run it from Terminal to see the error, and send the text it prints:
`"/Applications/Krishnamurti Foundation.app/Contents/MacOS/Krishnamurti Foundation" --windowed`

The app works offline from first launch (all texts, the topic index, video and podcast lists are bundled). Videos play from YouTube and podcast audio streams from Podbean, so both need a connection.

### Why the extra steps (packaging notes)

The zips are built on Linux with `@electron/packager`. `npm run package` checks every zip afterwards (`scripts/check-mac-zip.mjs`): the framework symlinks are stored as symlinks (`zip -y`), executable bits are kept, `Info.plist` names the right executable, and Electron's arm64 binaries still carry their valid ad-hoc "linker-signed" signatures (every page hash matches). What Linux cannot produce is a signature for the **bundle as a whole** (`Contents/_CodeSignature/CodeResources`, sealing `Info.plist` and the resources). Without it, and with the quarantine flag a browser adds to downloads, Gatekeeper on Apple silicon typically reports the app as "damaged" or refuses to open it with no useful message. `codesign --force --deep --sign -` on the Mac adds that bundle signature; `xattr -cr` removes the quarantine flag.

Ad-hoc signing the bundle on Linux would need an extra tool that is not used here, such as `rcodesign` (apple-codesign). The app is packaged without asar (plain files in `Contents/Resources/app`) so that the main process on Electron 11 reads the bundled data, including byte ranges of `read/bodies.pack`, with ordinary file calls; there is therefore no asar integrity digest either.

Signing and notarising (so the app opens without the steps above) needs an **Apple Developer ID** (Apple Developer Program, paid) and must be done on a Mac with Xcode tools: `@electron/osx-sign` then `@electron/notarize` (both come with `@electron/packager`), or `codesign` + `xcrun notarytool`.

## Develop

Requirements: Node 20+ to build (tested with Node 22). The app itself runs on Electron 11.5.0 on the Macs, so `src/` (main process, CommonJS, shared with the Linux Electron 45 build) must stay within Node 12 and Electron 11 APIs, and `app/` within what Chromium 87 supports (`node tests/compat.mjs` checks).

```sh
npm install                 # dev dependencies only: electron, @electron/packager, three @fontsource font packages
npm run fonts               # copy the OFL fonts into app/fonts/
npm run data                # rebuild the bundled data snapshot in app/data/ from the live sources
npm run serve               # serve app/ at http://127.0.0.1:5180/ to work on the UI in a browser
npm run web                 # build web/: the UI as a static website for testing (see below)
npm run serve:web           # serve web/ at http://127.0.0.1:5181/
npx electron . --windowed   # run the desktop app (on a Mac; without --windowed it starts as a full-screen kiosk)
npm run package             # stage (esbuild: chrome87 / node12), then build dist/*-mac-x64.zip, *-mac-arm64.zip (Electron 11.5.0) and *-linux-x64.zip (Electron 45.7.0) from the Electron zips in cache/electron11 and cache/electron45 (checked against SHASUMS256.txt), then check them; npm run package:download lets @electron/packager download them
```

### Web version for testing

`npm run web` writes `web/`, a plain static website with the same UI and the bundled data snapshot (about 44 MB, no Electron). Copy the folder to any static host or open it through a local server (`npm run serve:web`, or `node scripts/serve.mjs 5182 web --base /some/path/` to try it under a sub-path). It is not published anywhere by this repo.

- All paths are relative, so it works from a sub-path such as `https://host/some/path/`. Use https (or localhost): YouTube embeds use `https://www.youtube-nocookie.com/embed/` and need the page's own https origin as Referer.
- Differences from the desktop app: no startup refresh (it shows the snapshot it was built with). Like the desktop app it has no links to other sites and resets to Home after 20 idle minutes.
- A small service worker (`sw.js`: cache-first for versioned indexes, shards, fonts and images; cached byte ranges for `bodies.pack`; stale-while-revalidate for the app shell) keeps opened pages and data available offline. It only runs on https or localhost.
- `index.html` carries `noindex, nofollow` so a test copy is not picked up by search engines.

### Rebuild the data

`node scripts/build-data.mjs` fetches every source (about 300 MB of WordPress responses for ~3,000 transcripts and ~1,100 pages, a minute or two) and writes:

- `app/data/home-boot.json` — what Home draws first (coverage, Key Topics, latest videos/episodes, articles), ~5 KB
- `app/data/catalog.json` — all videos (Watch + audio talks) with format, genre, place (dictionary-encoded), dates, caption languages, transcript id
- `app/data/podcasts.json` — both podcasts, all episodes, chapters and series (descriptions in `app/data/ep/<show>-NNN.json`, loaded on the episode page)
- `app/data/topics.json` — topics with their resolved items
- `app/data/read-index.json` + `app/data/read/bodies.pack` — articles, transcripts, book extracts and quotes as plain-text blocks, each gzipped on its own and packed into one file; the index holds each text's byte offset and length (one text = one byte-range read)
- `app/data/refresh-meta.json` — the full read index (urls, modified dates) for the optional startup refresh only
- `app/data/search/` — the full-text index for the header search (`scripts/build-search.mjs`): `docs.json` plus one gzipped shard per two-letter word prefix
- `app/data/img/` — the two podcast covers, resized to 360×360 (needs ImageMagick `convert`)
- `app/data/coverage.json` — counts per section (the UI and the tests check against it)
- `app/data/build-report.json` — warnings, and any text that looked addressed to an AI agent (reported, never followed)

`--cache` reuses the responses saved in `cache/http/` by the previous run. Commit the regenerated `app/data/` with the release.

### Look

Black on white with the site's type: display serif headings, italic serif navigation, condensed uppercase labels. There are no box borders; sections are separated by whitespace, a 1 px hairline rule above each section, soft tinted panels (`#f6f6f4`) and filled fields and buttons (`#efefeb`). Keyboard focus always shows a 2 px outline. Text contrast is at least 6.4:1 on the tinted surfaces (WCAG AA needs 4.5:1).

Dark mode follows the Mac's appearance setting (`prefers-color-scheme`); the **Dark mode** toggle in the sidebar footer (bottom left) overrides it and is remembered in local storage (`kft.theme`); it shows `aria-pressed="true"` when dark. There is no toggle in the header. Dark text contrast is at least 6:1.

Topics: Key Topic tiles show the opening line of their first passage; a Key Topic page shows its passages as an open reading column with plain-text book credits, the Key Topic video (click to play, no poster image), the other items grouped by type (Videos, Talks and podcasts, Texts, Links), previous / next Key Topic, and up to four related topics (index topics that list at least one of the same items). The Index of Topics has a sticky A–Z rail with the filter on the right. The app adds no new external links.

### Fonts

kfoundation.org uses licensed fonts (Tiempos, Neue Haas Unica, Helvetica Neue Condensed). They are not bundled or loaded. The app uses free near-matches under the SIL Open Font License, bundled locally: **Source Serif 4** (headings, navigation, reading), **Inter** (interface text) and **Archivo Narrow** (uppercase labels). Licences are in `app/fonts/`.

### Tests

- `tests/compat.mjs` — engine guard for Electron 11 (Chromium 87 / Node 12): ES2021 syntax, no newer APIs or CSS, main process CommonJS, esbuild lowering to chrome87/node12.
- `tests/network.mjs` — pure-Node unit tests for the request allowlist (`src/main/network.cjs`) and settings precedence (`src/main/config.cjs`).
- `tests/main-sim.mjs` — main-process lifecycle checks (`src/main/main.cjs`) against an Electron 11 API stand-in: cold launch, `kft:ready`, Space-transition watchdog, staff exit (`Cmd+Option+Shift+E`, global shortcut, `SIGTERM`), blocked Option shortcuts, and GPU/renderer crash recovery.
- `tests/ui.mjs` — the UI in Playwright Chromium at 1280×800, 1440×900 and 1920×1080, for `TARGET=electron` (app/ with a stub of the preload bridge: config, version, data events) and `TARGET=web` (web/ served under a sub-path). Sections, counts against `coverage.json`, search and full-text search (one word, two-word AND, quoted phrase, diacritics, no result, cap 50 + show more, snippet marks, opening at the first match), audio player, YouTube embed URL and end-of-video reset, zero external links, the data fixes (4K Real Revolution, podcast uploads, Topic videos, places, caption codes, transcript dates and order, duplicates), Watch/Read sorting, Home order and video strip, the idle reset (Playwright clock), borders, contrast, dark mode, focus outlines, layout, console errors, offline use.
- `tests/bench.mjs` — performance numbers and, with `CHECK=1`, the targets (boot payload, cover sizes, data operations < 2 ms, one transcript < 5 ms, bounded text cache).

`tests/run.sh [electron|web|bench|all] [viewport]` starts the local servers and runs them (compat first). Playwright is not a dependency of this repo; point `PW` at an installed copy. `tests/refresh-sim.mjs` runs the startup refresh in Node.

## How it works

- `src/main/main.cjs` (Electron main, CommonJS for Electron 11 and 45): one instance; Centre kiosk mode (`config.cjs`); serves `app/` over a private `app://kft/` origin with `registerBufferProtocol` (small bundled files cached in memory, byte ranges for `bodies.pack`), with a data overlay in the user's Library written by the optional startup refresh (cheap change check first: ETags and WordPress `modified_after` counts). No external links and no browser: new windows are refused, the window cannot navigate away, frames may only load `https://www.youtube-nocookie.com/embed/<id>`, and `src/main/network.cjs` cancels every request outside the allowlist (`deploy/macos/network-allowlist.md`). No permissions except full screen.
- YouTube: the player is embedded from `youtube-nocookie.com` with `enablejsapi=1`; the page listens to the player's postMessage events (no YouTube script is loaded) to return to the poster when a video ends and to keep the idle reset from firing while a video plays. Embeds need an https Referer (otherwise error 153), so the app sends `https://org.kfoundation.desktop/`, its bundle ID.
- `src/main/preload.cjs`: a fixed bridge (settings, version, data-updated events). No Node access in the page, nothing that opens a browser.
- `src/shared/build-lib.cjs`: the data builder used by the build script and the refresh. Only allow-listed hosts are fetched. All site text is reduced to plain text and inserted with `textContent`.
- Performance: Home draws from `home-boot.json` before the indexes load; lists filter pre-normalised text over orders sorted once (integer date keys, one cached `Intl.Collator`); the global search is a single pass into rank buckets; a text is one byte range of `bodies.pack` and only the last 25 opened texts stay in memory; full-text search loads only the index shards for the query's words. Numbers: `tests/bench.mjs`.
- No analytics, accounts or ads, and no viewing history. Reading size and the dark-mode choice stay in local storage; listening positions are cleared by the idle reset.
