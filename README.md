# Soundbound

Music player for the terminal, with a desktop app for Windows, macOS and Linux. Type a song name, it searches YouTube, downloads the audio (cached in `temp/`) and plays it with mpv. Playlists are JSON files in `playlists/`.

[Download the latest desktop release](https://github.com/Erojase/Node-songs/releases/latest), or run the terminal app from source.

## Terminal app (macOS 15 or later)

```sh
bash utils/resourceProvision.sh   # downloads yt-dlp, ffmpeg, mpv into resources/ (sha256-verified)
npm install
npm start
```

The ffmpeg build is x86_64 only, so it runs under Rosetta on Apple Silicon. mpv is native; set `MPV_BIN` to use another mpv binary.

## Desktop app

Every push to `main` publishes a standalone desktop app for Windows, macOS and Linux. Each package includes Node, yt-dlp, mpv and ffmpeg; users do not need to install those separately. Releases are numbered `X.Y.Z` and each one bumps the patch; to bump the minor or major, push a tag such as `0.1.0` and the next release is `0.1.1`.

- macOS 15 or later: open `Soundbound-macos-arm64.dmg` (or `-x64` on Intel) and drag Soundbound onto Applications. The app is not notarized, so run `xattr -dr com.apple.quarantine /Applications/Soundbound.app` once. On Apple Silicon the bundled ffmpeg needs Rosetta.
- Linux x64: unpack `Soundbound-linux-x64.tar.gz` and run `soundbound/soundbound`. The archive includes Node, yt-dlp, mpv and ffmpeg.
- Windows (64-bit, 10 or later): run `Soundbound-Setup.exe`. The installer is not signed, so SmartScreen warns first: choose **More info**, then **Run anyway**. It installs for the current user, without admin rights, into `%LOCALAPPDATA%\Programs\Soundbound`, and adds Start menu and desktop shortcuts. Licences of the bundled programs are in its `licenses` folder, with links to the source code of the GPL ones: [ffmpeg 9.1](https://github.com/FFmpeg/FFmpeg/tree/n9.1) and [mpv 0.42.0](https://github.com/mpv-player/mpv/tree/v0.42.0).

The app keeps playlists, settings, history, downloaded songs and covers (YouTube thumbnails, at most 1,000) in `%LOCALAPPDATA%\Soundbound` on Windows, `~/Library/Application Support/Soundbound` on macOS and `~/.local/share/Soundbound` on Linux. Uninstalling leaves them. If something goes wrong, `engine.log` in that folder has the technical details.

It has History, Most played and Offline lists, settings, shuffle, repeat and radio. Click a timed lyric line to seek. **Lyrics** shows the best LRCLIB match, without the list of matches of the terminal app.

To develop, provision `resources/` (`utils/resourceProvision.ps1` on Windows, `bash utils/resourceProvision.sh` elsewhere), run `npm ci` and `npm run build:engine`, and copy or link `resources/` into `dist-engine/`. Then in `gui/` run `cargo run` with `SOUNDBOUND_ENGINE_DIR` set to the full path of `dist-engine` (it needs `node` on `PATH`).

## Queue

This and the sections below describe the terminal app.

- **Play Song**, **Add to Queue** and **Add Song** list up to 10 YouTube results. Nothing downloads until you choose one.
- **Add to Queue** keeps prompting, so you can line up several songs. Press enter on an empty line to finish.
- Queued songs are downloaded one at a time while the current one plays (the next 3 are prepared ahead), so the next song starts instantly.
- **Queue** shows what is next and its download state; enter removes the selected song.
- On the main menu, `r` cycles repeat (off, all, one) and `s` toggles shuffle. Repeat one replays the song when it ends; `n` still moves on. Turning shuffle off keeps the current order.
- **Radio** (Settings → *Radio when queue ends*, off by default): when the queue runs out, up to 10 related songs from YouTube's Mix for the last one are queued, skipping songs in your history. It costs one extra YouTube request per refill, and works only after a YouTube song. Repeat all never runs out, so it never triggers there.
- `n` skips to the next queued song. **Play Song** plays now and keeps the queue; **Play Playlist** replaces the queue with the playlist.
- **Playlists** also offers shuffle play, removing and moving songs, renaming, deleting (asks first) and importing a text file with one song per line or a YouTube playlist URL (up to 500 videos).
- Wherever a song name is asked for, you can paste a YouTube video link instead.
- After 3 songs in a row fail to start (for example with no network), the queue stops and keeps the remaining songs; `n` resumes.
- The current song and the upcoming list are saved to `temp/queue.json` and come back on the next start. Nothing plays by itself; `n` starts the first one.
- **Offline** lists the songs already downloaded and needs no internet. Enter plays from that song to the end of the list, replacing the queue. Lyrics still need a connection.
- **Most Played** ranks songs by how often you listened to half of them or 4 minutes (songs under 30s do not count), saved in `plays.json`. Play again or add to a playlist, as in History.
- **History** lists the last 100 songs played, newest first (saved in `history.json`). Choose one to play it again (the queue is kept) or add it to a playlist.

## Progressive playback (experimental)

Set `SOUNDBOUND_PROGRESSIVE=1` before starting to play full, range-capable audio sources through a pipe while the complete file downloads into the cache. Partial YouTube URLs and HLS sources continue to use the existing preview/download path. During pipe playback, pause or seek stops the pipe and waits for the cached file before resuming.

```sh
SOUNDBOUND_PROGRESSIVE=1 npm start
```

The default remains the preview-then-file path until progressive playback has been measured across real sources. See [the design and limits](docs/progressive-playback.md).

To compare first-range, preview, and full-download timings for one query, run `npx tsx scripts/bench-progressive.ts` (`BENCH_QUERY` overrides the default). The benchmark makes one full download for each path and reports byte readiness, not audible latency.

## Controls

- Main menu: left/right to move, enter to select.
- Lists: up/down, enter to choose, escape to go back.
- Text prompts: enter confirms, escape cancels.
- Ctrl+Alt+Space plays or pauses from any window. macOS needs the terminal app to be allowed under
  System Settings → Privacy & Security → Accessibility (and Input Monitoring); without it the shortcut is ignored and the rest still works.
- Volume changes apply immediately and are remembered for the next launch.
- Press l on the main screen or choose Lyrics to view timed lyrics for the current track. Use left/right to seek; the current line follows playback. LRCLIB is queried on demand and candidates are shown when metadata matching is uncertain.

On macOS the current song also appears in Control Center's Now Playing, with play/pause, next, seek and media keys. The helper needs `swiftc` (Xcode command line tools); rerun `utils/resourceProvision.sh` to build it.

## Scripts

| Command | What it does |
|---|---|
| `npm start` | run the app |
| `npm run typecheck` | `tsc --noEmit` (strict) |
| `npm test` | type check and every self-check |
| `npm run build` | bundle + package a macOS binary into `dist/` (copies `resources/` next to it) |
| `npx tsx scripts/<name>-check.ts` | run one self-check |

## Layout

`index.ts` wiring · `menu.ts` and `screens/` terminal UI · `queue.ts` sequencing · `player.ts` mpv · `fetcher.ts` cache and downloads · `resolver.ts` and `sources/` music sources · `engine.ts` and `gui/` desktop app

## Notes

Downloading from YouTube may violate its Terms of Service. Use for content you are allowed to download.
By default, cached audio older than 30 days is deleted at startup and the cache is capped at 500 MB; both are in Settings.
