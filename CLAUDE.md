# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Soundbound: a macOS-first terminal music player (TypeScript, Node 22). You type a song name, it searches YouTube with yt-dlp, downloads the audio, and plays it with mpv (macOS 15 or later). `README.md` has setup and user-facing controls.

## Commands

```sh
bash utils/resourceProvision.sh   # one-time: yt-dlp, ffmpeg, mpv into resources/ (sha256-verified, pinned versions)
npm start                         # tsx index.ts (needs an interactive TTY)
npm run typecheck                 # tsc --noEmit, strict
npm test                          # typecheck + every scripts/*-check.ts, in a chain
npx tsx scripts/queue-check.ts    # run a single check
npm run build                     # utils/compile.sh: esbuild bundle + pkg binaries into dist/ (copies resources/)
```

There is no test framework and no linter. Each `scripts/*-check.ts` is a plain `node:assert` script that exits non-zero on failure. Add a new check to the `test` chain in `package.json`. `player-check` needs `resources/ffmpeg` and `resources/mpv.app` (it plays silently with volume 0). `LIVE=1 npx tsx scripts/fetcher-check.ts` runs the live network timing, which `npm test` does not. `scripts/bench-youtube.ts` and `scripts/bench-sources.ts` are the (network) benchmarks behind the docs; keep their request budgets small.

## Architecture

- Synced lyrics use lyrics.ts for LRCLIB requests, metadata ranking, and LRC parsing. Track.artist is retained from sources for matching; Player.currentTrack updates the menu when the selected track changes. The lyrics screen follows Player.position and caches results in memory for the session.

Data flow: `Input` (raw keys) → `Menu` (screens, rendering in `ui.ts`) → `Queue` (sequencing) → `Player` (mpv process) → `Fetcher` (cache, downloads) → `Resolver` (races the music sources in `sources/`).

- `index.ts` only wires things together: `Input.init()`, a `Player` whose `onChange` calls `menu.refresh()`, `startHotkeys(player)`, then `menu.run()`.
- `Queue` owns the current song and the upcoming list. It prepares (resolves and downloads) the next 3 songs one at a time while the current one plays, and advances on the player's finish callback. A `gen` counter discards stale async work when the current song is replaced (`playNow`, skip). A cold current song is started with `player.playQuery` so the instant preview can kick in. Playlists are played by loading them into the queue. Given a file (`temp/queue.json`, from `index.ts`), it saves current + upcoming on every change and loads them back as upcoming, without playing.
- `Player` is the mpv process state machine (`Idle`/`Paused`/`Playing`). `onFinish` fires only on a natural end, never on pause, replace or kill. `playQuery` starts the full file if it is already there (`previewDelayMs`, default 0), otherwise plays `fetcher.preview()` and crossfades to the full file at the same position when it arrives. `position` comes from mpv over its JSON IPC socket (`mpv.ts`), extrapolated by at most 0.25s between updates.
- `SOUNDBOUND_PROGRESSIVE=1` opts cold full, non-HLS range sources into pipe playback while `Fetcher` writes an atomic cache file. Partial/HLS sources are excluded. Pause/seek abort the pipe and fall back to a complete local file before resuming; queue look-ahead still downloads complete files. See `docs/progressive-playback.md`.
- `Resolver` (`resolver.ts`) turns a query into a playable `SourceHit`: sources are raced with hedged starts (a later source starts after `hedgeMs`, or at once if the earlier ones fail), every stream URL is probed with a 1-byte Range request, per-source health trips a circuit breaker, and last-resort sources only run when everything else failed and only with a title/artist match check. `sources/index.ts` holds the production order. Sources implement `Source` from `sources/types.ts`.
- `Fetcher` caches query results in `temp/audio/search-cache.v4.json` and files as `temp/audio/<id>.<ext>` (YouTube ids are bare, other sources are `<source>-<id>`). Downloads use `.part` names and are renamed when done; concurrent requests for the same id share one promise.
- `Menu` is a single screen-render loop. `show()` sets the repaint target, and a 250ms ticker repaints only while something plays. `key()` handles the global keys (space, +/-, n, q) before returning a key to the current screen. `select()` takes either a list or a function, so the queue screen updates live.
- Larger screens live in `screens/` (lyrics, playlists, history, settings): a class that takes a `ScreenContext` (`screens/screen.ts`) plus its own dependencies and has `run()`. `Menu` builds one of each and lists it in `options`; put new screens there.
- `paths.ts` exports `appDir`: the executable's directory in a `pkg` build, else the source dir; `resources/` resolves from it. Everything the app writes (`temp/`, `playlists/`, `settings.json`, `history.json`, `plays.json`, `hotkeys.log`) resolves from `dataDir` (`SOUNDBOUND_DATA_DIR`, default `appDir`), because `__dirname` inside a packaged binary is a read-only snapshot.
- OS-specific integrations are external helper programs: source in `platform/<os>/`, binary in `resources/`, picked by `process.platform` and driven over stdin/stdout. `platform/nowplaying.ts` (macOS Now Playing and media keys) is the pattern to follow for new ones.
- `hotkeys.ts` is the global shortcut listener (`node-global-key-listener`). It is optional: failures go to `hotkeys.log`, never to the raw-mode terminal.

## Things that are easy to get wrong

- **yt-dlp must be the onedir build.** The single-file `yt-dlp_macos` re-extracts itself and macOS re-verifies it on every run (about 13s per call). `resourceProvision.sh` installs the onedir zip and warms it once. `YTDLP_BIN` overrides the binary.
- **Stream URLs are not all equal** (see `docs/youtube-spikes.md`, `docs/sources.md`; the spike numbers there are optimistic, see below):
  - `youtubei.js` (ANDROID_VR/IOS/YTMUSIC) resolves in ~1s, but its URLs serve **only the first ~1MB at offset 0** over plain HTTP (ranges past that, unranged requests and `range=` params all 403). That is about 62s of audio: good as a preview, useless as a download. Such hits are marked `partial` and the full file comes from a yt-dlp download.
  - yt-dlp `web_embedded` URLs allow any range, but about half of freshly extracted ones are dead (403), so the resolver probes them. Downloads use yt-dlp's default client: `web_embedded` stopped offering audio-only formats (December 2026).
  - Don't play stream URLs directly in the player: ffplay (used before mpv) died about half the time. Always download, then play the file.
- **Probing is not enough.** A `bytes=0-1` probe passes for URLs that fail later chunks, so test real downloads (multi-chunk), not just liveness, when evaluating a source.
- **yt-dlp must be the onedir build.** The single-file `yt-dlp_macos` re-extracts itself and macOS re-verifies it on every run (about 13s per call). `resourceProvision.sh` installs the onedir zip and warms it once. `YTDLP_BIN` overrides the binary.
- **`youtubei.js` is ESM-only**: it is loaded with a dynamic `import()`, and its n/sig evaluator runs in a `vm` context with a time limit (not a hard security boundary). Not yet verified inside the `esbuild`/`pkg` build.
- **mpv is the bundled `resources/mpv.app`** (macOS 15 or later). `MPV_BIN` overrides the binary. It runs with `--no-config`, no media keys and no Dock presence, so the app keeps control of those.
- **Pause keeps the mpv process** (IPC `pause`), and volume changes apply live. Progressive (pipe) playback is the exception: pause kills the pipe.
- **The macOS media key is not visible** to `node-global-key-listener` (no media keys in its table). The working global control is Ctrl+Alt+Space; `HOTKEY_DEBUG=1` logs real key names. See `docs/hotkeys.md`.
- **The search cache filename is versioned** (`.v4`). Bump it if the cached `Track` shape changes.
- **Don't hammer YouTube in tests.** About 60 extractions in an hour made results flaky and noisy. Live tests should use volume 0.

## Testing the TUI

Drive it in a pty (Python `pty.fork`), run `node_modules/.bin/tsx index.ts` directly (not through `npx`, which adds a wrapper process), use a non-blocking `waitpid` with a `SIGKILL` fallback, and never leave child processes behind. Keys: arrows are `\x1b[A/B/C/D`, enter is `\r`, escape is `\x1b`. Press `-` 20 times to get the volume to 0 before queuing real songs.

`resources/`, `temp/`, `playlists/` and `dist/` are gitignored. Worktrees need `resources/` symlinked in to run the checks.
