# Windows GUI (GPUI) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Windows app, installed by double-click, that lets a non-developer search and play music with Soundbound without seeing a terminal.

**Architecture:** The TypeScript engine stays. A new `engine.ts` entry point drives `Player`, `Queue` and `Playlist` through JSON lines on stdin/stdout. A Rust GPUI app in `gui/` starts it as a child process and draws the screens.

**Tech Stack:** TypeScript / Node 22, Rust, `gpui-kit` 1.1.0 (GPUI 0.3.0), mpv 0.42.0, yt-dlp 2026.12.12, ffmpeg 9.1, Inno Setup, GitHub Actions.

**Spec:** the Design section below.

## Design

Agreed with the user:
- Friendlier and better looking than the terminal app, for non-developers.
- The first such user runs Windows and uses Spotify today.
- The engine stays in TypeScript. Only the interface is Rust.

Choices made by the planner (**correct these before execution**):
- One dark window. Playlists in a left sidebar, a search box on top, the queue in the middle, a player bar at the bottom (play/pause, next, seek, volume).
- Search plays the single best match, as the terminal app does. There is no list of results.
- Playlists: create, play, add the current song, remove a song, delete.
- Not in this version: lyrics, settings, playlist import/rename/reorder, media keys, global hotkeys, progressive playback, album art, auto-update, code signing, Linux, a macOS app bundle.
- The terminal app keeps working unchanged.
- Windows x64 only. Windows builds come from GitHub Actions because development is on macOS.

Known consequences:
- The installer is unsigned, so Windows SmartScreen shows a warning on first run.
- When YouTube changes break yt-dlp, the friend needs a new installer.

## Global Constraints

- Code, data and downloads must work when the install folder is read-only: all writes go under `SOUNDBOUND_DATA_DIR`.
- stdout of the engine carries protocol lines only. Logs go to stderr or a file.
- Downloads in provisioning scripts are pinned and sha256-verified.
- Automated tests do not call YouTube.
- New TypeScript checks are `node:assert` scripts in `scripts/`, added to the `test` chain in `package.json`.

## Review Focus

1. A song is not found or the network is down: an error message appears and the app stays usable (Task 2 test, Task 5).
2. The Windows user name has spaces or non-ASCII letters (`C:\Users\José Pérez`): playback works (Task 1 test).
3. The window is closed while a song plays: no `node.exe` or `mpv.exe` stays running (Task 2 test, Task 7 checklist).
4. The engine crashes or cannot start: the window says so instead of freezing (Task 4 test).
5. An invalid request (blank search, bad playlist name, unknown command): an `error` event, no crash (Task 2 test).

---

### Task 1: Portable paths and mpv

**Files:** Modify `paths.ts`, `mpv.ts`, `player.ts:48`, `fetcher.ts:72`, `playlist.ts:34`, `settings.ts:19`, `log.ts:5`, `package.json`. Create `scripts/paths-check.ts`.

**Interfaces:**
- Produces: `paths.ts` exports `dataDir: string` = `process.env.SOUNDBOUND_DATA_DIR || appDir`.
- Produces: `mpv.ts` exports `mpvBin(platform: NodeJS.Platform = process.platform): string` and `mpvArgs(socketPath: string, source: string, opts: MpvOptions, platform: NodeJS.Platform = process.platform): string[]`.

- [ ] **Step 1: Write the failing test** `scripts/paths-check.ts`

```ts
import assert from "assert";
import path from "path";

process.env.SOUNDBOUND_DATA_DIR = path.join("C:", "Users", "José Pérez", "Soundbound");
delete process.env.MPV_BIN;

(async () => {
    const { dataDir } = await import("../paths");
    const { mpvBin, mpvArgs } = await import("../mpv");

    assert.equal(dataDir, process.env.SOUNDBOUND_DATA_DIR);
    assert.ok(mpvBin("win32").endsWith(path.join("resources", "mpv", "mpv.exe")));
    assert.ok(mpvBin("darwin").endsWith(path.join("mpv.app", "Contents", "MacOS", "mpv")));

    const song = path.join(dataDir, "temp", "audio", "a.m4a");
    const win = mpvArgs("pipe", song, { volume: 50 }, "win32");
    assert.ok(!win.some((a) => a.startsWith("--macos-")));
    assert.equal(win[win.length - 1], song);
    assert.ok(mpvArgs("sock", song, { volume: 50 }, "darwin").includes("--macos-app-activation-policy=prohibited"));
})().catch((e) => { console.error(e); process.exit(1); });
```

- [ ] **Step 2:** Run `npx tsx scripts/paths-check.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. Replace `appDir` with `dataDir` for `temp/`, `playlists/`, `settings.json` and the log. `resources/` stays on `appDir`. Create `dataDir/temp` recursively before the first write in `log.ts`. `mpvArgs` adds `--audio-fallback-to-null=yes` only when `MPV_AUDIO_FALLBACK` is set (CI has no sound card).
- [ ] **Step 4:** Add the check to the `test` chain. Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit `refactor: make data dir and mpv launch portable`.

### Task 2: Engine protocol

**Files:** Create `engine-core.ts`, `engine.ts`, `scripts/engine-check.ts`. Modify `package.json`.

**Interfaces:**
- Consumes: `Queue`, `Playlist`, `Player`, `dataDir`.
- Produces: `createEngine(deps: { player: EnginePlayer; playlists: Playlist; send: (e: EngineEvent) => void }): { handle(line: string): Promise<void>; publish(): void }`. `EnginePlayer` is the `Pick<Player, ...>` of the members used.
- Produces the protocol, one JSON object per line.

Commands (`cmd`): `play {query}`, `enqueue {query}`, `toggle`, `next`, `seek {seconds}`, `volume {value}`, `remove {index}`, `playlists`, `playlist.create {name}`, `playlist.delete {name}`, `playlist.play {name}`, `playlist.add {name, song, link?}`, `playlist.removeSong {name, index}`.

Events (`event`):

```ts
type ItemView = { label: string; state: "queued" | "preparing" | "ready" | "failed" };
type EngineEvent =
  | { event: "state"; playback: "idle" | "paused" | "playing"; current: (ItemView & { title: string; artist: string | null; link: string | null }) | null;
      position: number; duration: number | null; volume: number; upcoming: ItemView[] }
  | { event: "playlists"; playlists: { name: string; songs: { name: string; link: string | null }[] }[] }
  | { event: "error"; message: string };
```

- [ ] **Step 1: Write the failing test** `scripts/engine-check.ts`. Use a fake player like the one in `scripts/queue-check.ts` (labels starting with `bad` reject) and a `Playlist` in a temp dir. Assert:
  - `play {query:"song a"}` leads to a `state` event with `current.label === "song a"`.
  - `play {query:"bad song"}` leads to an `error` event whose message contains `bad song`; a following `play` still works.
  - `not json`, `{"cmd":"nope"}`, `play {query:"   "}` and `playlist.create {name:"../x"}` each send exactly one `error` and do not reject.
  - `playlist.create`, `playlist.add` (with `link`), `playlist.play` leave the first song as `current`.
  - Spawn the real entry point with `tsx engine.ts` and `SOUNDBOUND_DATA_DIR` set to a temp dir, close its stdin: it exits with code 0 within 5 s, and every stdout line parses as JSON.
- [ ] **Step 2:** Run `npx tsx scripts/engine-check.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement `engine-core.ts`. `playlist.play` calls `queue.clear()`, `queue.playNow` for the first song, then `queue.add` for the rest. `playlist.*` commands that change data send a `playlists` event after.
- [ ] **Step 4:** Implement `engine.ts`: set `console.log = console.error` first, wire `Fetcher`, `Settings`, `Player`, `Playlist`, `startNowPlaying` as `index.ts` does (no `Input`, `Menu` or hotkeys), read stdin with `readline`, call `publish()` every 250 ms while playing, `process.exit(0)` when stdin closes (this also kills mpv).
- [ ] **Step 5:** Add the check to the `test` chain. Run `npm test`. Expected: PASS.
- [ ] **Step 6:** Commit `feat: add JSON-lines engine for the GUI`.

### Task 3: The engine on Windows

This task comes before the GUI because it holds the largest unknowns.

**Files:** Create `utils/resourceProvision.ps1`, `utils/buildEngine.mjs`, `.github/workflows/windows.yml`. Modify `package.json` (`"build:engine": "node utils/buildEngine.mjs"`), `.gitignore` (`dist-engine`).

**Interfaces:**
- Produces: `npm run build:engine` writes `dist-engine/engine.js` (esbuild, `platform=node`, `format=cjs`).
- Produces: the script fills `resources/` with `yt-dlp.exe` (plus `_internal/`), `ffmpeg.exe`, `mpv/mpv.exe`.

Pinned downloads:

| File | URL | sha256 |
|---|---|---|
| yt-dlp | `https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/yt-dlp_win.zip` | `838224680e56894d2873fad6441c29a6f52641d96f7ecfd03dd3c799be53a9d7` |
| mpv | `https://github.com/mpv-player/mpv/releases/download/v0.42.0/mpv-v0.42.0-x86_64-pc-windows-msvc.zip` | `8dd69cbab079086765fa5d873c09513b2834b85d146c1301718a757e8c0595ef` |
| ffmpeg | `https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip` | `b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd` |

- [ ] **Step 1:** Write the script. Keep the DLLs beside `mpv.exe`. Take only `ffmpeg.exe` from the ffmpeg zip's `bin/`. Fail on a hash mismatch.
- [ ] **Step 2:** Write `buildEngine.mjs`. Run `npm run build:engine`, then `echo '{"cmd":"playlists"}' | node dist-engine/engine.js`. Expected: one `playlists` JSON line, exit 0. This proves the bundle loads.
- [ ] **Step 3:** Write the workflow on `windows-latest`, Node 22: `npm ci`, the script, `npm test` with `MPV_AUDIO_FALLBACK=1`, `npm run build:engine`.
- [ ] **Step 4:** Ask the user before pushing. Push and run the workflow. Expected: green. Fix failures at the root (hardcoded macOS binary names use `mpvBin()` or a `.exe` suffix; macOS-only checks skip on `win32` with a printed reason).
- [ ] **Step 5:** Commit `build: provision and test the engine on Windows`.

### Task 4: GUI crate and engine client

**Files:** Create `gui/Cargo.toml`, `gui/src/main.rs`, `gui/src/protocol.rs`, `gui/src/engine.rs`. Modify `.gitignore` (`gui/target`). Commit `gui/Cargo.lock`.

**Interfaces:**
- Consumes: the protocol of Task 2.
- Produces: `protocol::Command` and `protocol::Event` (serde, tagged by `cmd` and `event`), with field names as in Task 2.
- Produces: `Engine::spawn(cmd: std::process::Command) -> std::io::Result<(Engine, futures::channel::mpsc::UnboundedReceiver<Event>)>`, `Engine::send(&mut self, c: &Command) -> std::io::Result<()>`. `Drop` closes stdin, waits up to 3 s, then kills.
- Produces: `engine_command() -> std::process::Command`: folder = `SOUNDBOUND_ENGINE_DIR` or `<exe dir>/engine`; program = `<folder>/node.exe` if present, else `node`; argument `<folder>/engine.js`; env `SOUNDBOUND_DATA_DIR` = `dirs::data_local_dir()/Soundbound` unless already set; on Windows `creation_flags(0x08000000)` (no console window).
- `Event::Closed` is produced by the client when the child's stdout ends.

Dependencies: `gpui-kit = "1.1.0"`, `serde` (derive), `serde_json`, `futures`, `dirs`.

- [ ] **Step 1: Write failing tests** in `protocol.rs` and `engine.rs`:
  - `Command::Play { query: "x".into() }` serializes to `{"cmd":"play","query":"x"}`.
  - `Command::PlaylistRemoveSong { name: "a".into(), index: 0 }` serializes with `"cmd":"playlist.removeSong"`.
  - A `state` line with `current: null` and `duration: null` deserializes.
  - `engine_child_exit_yields_closed`: spawn `node -e "process.exit(1)"`; the receiver yields `Event::Closed`.
  - `garbage_lines_are_skipped`: spawn `node -e "console.log('junk')"`; the only item is `Event::Closed`.
- [ ] **Step 2:** Run `cargo test --manifest-path gui/Cargo.toml`. Expected: FAIL.
- [ ] **Step 3:** Implement. A std thread reads stdout lines and forwards them.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** `main.rs` opens one empty window titled `Soundbound` with `gpui_kit::application().with_assets(gpui_kit::assets::Assets)`, `gpui_kit::init(cx)`, `gpui_kit::open_window`. Add `#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]`. Run `cargo run --manifest-path gui/Cargo.toml` on macOS. Expected: the window opens.
- [ ] **Step 6:** Add `cargo test` and `cargo build --release` to the Windows workflow. Commit `feat: add GPUI shell and engine client`.

### Task 5: Search, queue and player bar

**Files:** Create `gui/src/app.rs`, `gui/src/player_bar.rs`, `gui/src/queue_view.rs`, `gui/src/model.rs`. Modify `gui/src/main.rs`.

**Interfaces:**
- Consumes: `Engine`, `Command`, `Event`.
- Produces: `model::Model { state: Option<StateEvent>, playlists: Vec<PlaylistData>, error: Option<String>, closed: bool }`, `Model::apply(&mut self, e: Event)`, `model::format_time(seconds: f64) -> String`.
- Produces: `app::App` view, which owns the `Engine` and the `Model`.

- [ ] **Step 1: Write failing tests** in `model.rs`: `format_time(0.0) == "0:00"`, `format_time(75.4) == "1:15"`, `format_time(3600.0) == "60:00"`; `apply(Error)` sets `error`; `apply(Closed)` sets `closed`.
- [ ] **Step 2:** Run `cargo test`. Expected: FAIL.
- [ ] **Step 3:** Implement `model.rs`. Run tests. Expected: PASS.
- [ ] **Step 4:** Build the screens with `gpui-kit` components (`Input`, `Button`, `Slider`, list), dark theme. Check the component APIs at <https://gpui-kit.com/docs/getting-started>.
  - Enter in the search box sends `play`; a second button, "Add to queue", sends `enqueue`. Blank input sends nothing.
  - The current song shows "Loading…" while its state is `preparing`.
  - The seek slider sends `seek` on release, not while dragging.
  - `error` shows a dismissible banner. `closed` shows "The player stopped. Close and reopen Soundbound."
- [ ] **Step 5:** Manual check on macOS: `npm run build:engine`, link `dist-engine/resources` to `../resources`, then `SOUNDBOUND_ENGINE_DIR=$PWD/dist-engine cargo run --manifest-path gui/Cargo.toml`. Verify: search plays, pause, seek, volume, queue add and remove, next. Send a screenshot to the user for feedback on the look.
- [ ] **Step 6:** Commit `feat: add search, queue and player bar`.

### Task 6: Playlists sidebar

**Files:** Create `gui/src/playlist_view.rs`. Modify `gui/src/app.rs`, `gui/src/model.rs`.

**Interfaces:**
- Consumes: `Model.playlists`, the `playlist.*` commands.

- [ ] **Step 1: Write the failing test** in `model.rs`: a second `playlists` event replaces the first. Run, expect FAIL, implement, expect PASS.
- [ ] **Step 2:** Build the sidebar: send `playlists` at start; list names; new-playlist field; open a playlist to see songs; Play; Add current song (sends `playlist.add` with `current.title` and `current.link`); remove song; delete playlist behind a confirm dialog.
- [ ] **Step 3:** Manual check on macOS: each action above, then restart the app and confirm the playlists are still there.
- [ ] **Step 4:** Commit `feat: add playlists sidebar`.

### Task 7: Installer

**Files:** Create `installer/soundbound.iss`. Modify `.github/workflows/windows.yml`, `README.md`.

**Interfaces:**
- Consumes: the release `.exe`, `dist-engine/engine.js`, `resources/`.
- Produces: artifact `Soundbound-Setup.exe`.

- [ ] **Step 1:** Workflow stages `soundbound.exe`, `engine/engine.js`, `engine/node.exe` (Node `v22.24.0` `win-x64/node.exe`, sha256 `f691be7921d1e32d13307f3ed4ef16958d2ea36b69586c5a51043cbd220ca825`), `engine/resources/`, and the licence files of mpv, ffmpeg, yt-dlp and Node.
- [ ] **Step 2:** Inno Setup script: `PrivilegesRequired=lowest`, install to `{localappdata}\Programs\Soundbound`, Start menu and desktop shortcuts, launch after install.
- [ ] **Step 3:** Run the workflow. Expected: green, with the installer as an artifact.
- [ ] **Step 4:** Checklist on a real Windows PC, ideally the friend's: install past SmartScreen; search and play a song; pause, seek, next; make a playlist; close the window and confirm Task Manager shows no `node.exe` or `mpv.exe`; reopen and confirm the playlist is there.
- [ ] **Step 5:** Add a short Windows section to `README.md`. Commit `build: add Windows installer`.
