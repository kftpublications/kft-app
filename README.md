# Krishnamurti Foundation — desktop app for macOS

A desktop app for the Krishnamurti Centre's Mac computers. It is a separate codebase from the KFT phone app (it shares no files with it) and is meant to live on the `desktop-mac` branch of `kftpublications/kft-app`.

Sections: **Home**, **Topics**, **Watch** (Extracts, Full-length videos, Documentaries, Subtitles), **Listen** (audio-only YouTube talks, Urgency of Change, The Krishnamurti Collection), **Read** (Articles, Transcripts, Book extracts, Quotes), **Saved**, plus a search across everything. Home has no daily quote and no Instagram.

Everything comes from public sources; nothing is written by hand into the app:

| Section | Source |
|---|---|
| Topics | kfoundation.org/topics/ (Key Topics and the Index of Topics), each link resolved to the item in the app |
| Watch, Listen (audio talks) | the published KFT app library at kftpublications.github.io/kft-app/data/ (YouTube channel RSS + the kfoundation.org media archive with its format labels, genres and caption languages) |
| Listen (podcasts) | the published podcast JSON plus the Podbean RSS feeds (newer episodes are added from RSS) |
| Read | kfoundation.org WordPress REST API (`pages`, `kft_transcript`), kfoundation.org/articles/ and /quotes/ |

How the Watch sub-sections are decided:
- **Extracts**: archive format label "Video extract" (plus YouTube Shorts and the earlier channel rules of the phone app's library).
- **Full-length videos**: format label "Full video". Items labelled "Full audio" are audio-only and appear under Listen instead.
- **Documentaries**: full videos in the kfoundation.org archive genre **Film** (`kft_media_genre` 32). The site has no "documentary" category, so this is the closest label it provides.
- **Subtitles**: videos whose kfoundation.org media page lists caption languages (the page's `kftSubtitlesConfig` languages). Filter by language in the app.

## Install on a Mac (unsigned build)

1. Download the zip for your Mac: `…-mac-arm64.zip` for Apple silicon (M1 and later), `…-mac-x64.zip` for Intel Macs. (Apple menu > About This Mac shows which.)
2. Double-click the zip. Drag **Krishnamurti Foundation.app** into **Applications**.
3. The app is not signed, so macOS blocks the first launch. Either:
   - In Applications, **right-click (or Control-click) the app > Open**, then click **Open** in the dialog; or
   - Try to open it once, then go to **System Settings > Privacy & Security**, scroll down to the message about "Krishnamurti Foundation", click **Open Anyway**, and confirm.
   This is needed only once per Mac.
4. If macOS says the app "is damaged and can't be opened" (this can happen with files downloaded through some browsers), open Terminal and run:
   `xattr -dr com.apple.quarantine "/Applications/Krishnamurti Foundation.app"`

The app works offline from first launch (all texts, the topic index, video and podcast lists are bundled). When the Mac is online it checks the live sources at startup and adds anything new. Videos play from YouTube and podcast audio streams from Podbean, so both need a connection; saving a podcast episode downloads it for offline listening.

Signing and notarising (so the app opens without the steps above) needs an **Apple Developer ID** (Apple Developer Program, paid) and must be done on a Mac with Xcode tools: `@electron/osx-sign` then `@electron/notarize` (both come with `@electron/packager`), or `codesign` + `xcrun notarytool`. Packaging on a Mac also enables Electron's asar integrity check, which cannot be applied from Linux.

## Develop

Requirements: Node 20+ (tested with Node 22).

```sh
npm install                 # dev dependencies only: electron, @electron/packager, three @fontsource font packages
npm run fonts               # copy the OFL fonts into app/fonts/
npm run data                # rebuild the bundled data snapshot in app/data/ from the live sources
npm run serve               # serve app/ at http://127.0.0.1:5180/ to work on the UI in a browser
npx electron .              # run the desktop app (on a Mac)
npm run package             # build dist/*-mac-arm64.zip and dist/*-mac-x64.zip (works on macOS and Linux)
```

### Rebuild the data

`node scripts/build-data.mjs` fetches every source (about 300 MB of WordPress responses for ~3,000 transcripts and ~1,100 pages, a minute or two) and writes:

- `app/data/catalog.json` — all videos (Watch + audio talks) with format, genre, place, dates, caption languages, transcript link
- `app/data/podcasts.json` — both podcasts, all episodes, chapters and series
- `app/data/topics.json` — topics with their resolved items
- `app/data/read-index.json` + `app/data/read/*.json.gz` — articles, transcripts, book extracts and quotes as plain-text blocks, gzip-sharded
- `app/data/coverage.json` — counts per section (the UI and the tests check against it)
- `app/data/build-report.json` — warnings, and any text that looked addressed to an AI agent (reported, never followed)

`--cache` reuses the responses saved in `cache/http/` by the previous run. Commit the regenerated `app/data/` with the release.

### Fonts

kfoundation.org uses licensed fonts (Tiempos, Neue Haas Unica, Helvetica Neue Condensed). They are not bundled or loaded. The app uses free near-matches under the SIL Open Font License, bundled locally: **Source Serif 4** (headings, navigation, reading), **Inter** (interface text) and **Archivo Narrow** (uppercase labels). Licences are in `app/fonts/`.

### Tests

`tests/ui.mjs` runs the web UI in Playwright Chromium at 1280×800, 1440×900 and 1920×1080: every section loads, counts match `coverage.json`, search, audio playback in the persistent player, the YouTube embed URL, no console errors, no overflow or clipped text, offline use. Screenshots go to `shots/`. Playwright is not a dependency of this repo; point `PW` at an installed copy (see `tests/run.sh`). `tests/refresh-sim.mjs` runs the startup refresh in Node.

## How it works

- `src/main/main.js` (Electron main): serves `app/` from the bundle over a private `app://kft/` origin, with a data overlay in the user's Library (`~/Library/Application Support/Krishnamurti Foundation/data`) written by the startup refresh. External links open in the default browser; the window cannot navigate away; no permissions except full screen.
- YouTube: the player is embedded from `youtube-nocookie.com`. Embeds need an https Referer (otherwise YouTube shows error 153), so the app sends `https://org.kfoundation.desktop/`, its bundle ID. "Open on YouTube" is always offered as a fallback.
- `src/main/preload.cjs`: a fixed bridge (open link, download/remove episode, data-updated events). No Node access in the page.
- `src/shared/build-lib.mjs`: the data builder used by both the build script and the app's refresh. Only allow-listed hosts are fetched (kfoundation.org, krishnamurticentre.org.uk, kftpublications.github.io, Podbean feeds). All site text is reduced to plain text and inserted with `textContent`.
- No analytics, accounts or ads. Saved items, reading size and listening position stay in the app's local storage on that Mac.
