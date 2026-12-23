# mpv Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace ffplay with mpv so the preview-to-full swap is a crossfade with no audible gap.

**Architecture:** A new `mpv.ts` wraps one mpv process and its JSON IPC socket. `crossfade.ts` aligns a second, muted process with the first and ramps between them. `Player` keeps its public interface and uses these in place of `spawn(ffplay)`.

**Tech Stack:** TypeScript, Node 22 (`net`, `child_process`), mpv v0.42.0. No new npm dependency.

**Spec:** `docs/superpowers/specs/2026-12-23-mpv-migration-design.md`. A working prototype of the alignment is `/private/tmp/claude-501/s/237018790280/scratchpad/xfade.mjs` (temporary; this plan is enough without it).

## Global Constraints

- mpv v0.42.0, assets `mpv-v0.42.0-macos-15-{arm,intel}.zip` from `https://github.com/mpv-player/mpv/releases/download/v0.42.0/`.
- arm sha256 `be1b8d2445e6880860869c080b8710dee189721f1fa4689840db6a2c10d7be69`; intel sha256 `2d2f34350ff844b6014c35f21ca142937275e19c0c673150a8564fcd2f3bfa14`.
- macOS 15 or newer. `ffmpeg` stays. ffplay is removed with no fallback.
- Every mpv process gets: `--no-config --no-video --no-terminal --input-ipc-server=<socket> --input-media-keys=no --media-controls=no --macos-app-activation-policy=prohibited`.
- mpv volume is cubic: always send `100 * Math.cbrt(volume / 100)`.
- `onFinish` fires on a natural end only, never on pause, replace, seek or kill.
- Branch `feat/mpv-migration`; do not commit on `main`.
- Tests run at volume 0.

## Review Focus

1. Seeking to the end while paused: stays paused, `onFinish` does not fire (Task 3).
2. Preview clip ends while the crossfade is still aligning: the full file carries on, no early `onFinish` (Task 4).
3. mpv not installed: a clear message at startup, not a queue that skips through every song (Task 3).
4. Volume changed during a crossfade: the surviving process ends at the new volume (Task 4).
5. Arrow key held right after a song starts, before the IPC socket connects: the last seek wins (Task 2).

---

### Task 1: Provision mpv

**Files:** Modify `utils/resourceProvision.sh`

**Interfaces:** Produces `resources/mpv.app/Contents/MacOS/mpv`. ffplay stays until Task 5.

- [ ] **Step 1:** `git checkout -b feat/mpv-migration`
- [ ] **Step 2:** In the script, pick asset and sha256 by `uname -m` (`arm64` → arm, else intel). Skip if `mpv.app` exists. Otherwise `fetch` the zip, unzip it (it holds `mpv.tar.gz`), extract that (it holds `mpv.app`), delete both archives. Next to the yt-dlp warm-up, run `./mpv.app/Contents/MacOS/mpv --version >/dev/null`.
- [ ] **Step 3:** Run `bash utils/resourceProvision.sh && resources/mpv.app/Contents/MacOS/mpv --version | head -1`. Expected: `mpv v0.42.0 ...`. In a worktree, `resources/` is a symlink to the main checkout.
- [ ] **Step 4:** Commit: `build: provision mpv`

### Task 2: mpv process wrapper

**Files:** Create `mpv.ts`, `scripts/mpv-check.ts`; modify `package.json` (add the check to `test`, before `player-check`)

**Interfaces (produces):**

```ts
export function mpvBin(): string;                  // process.env.MPV_BIN ?? <appDir>/resources/mpv.app/Contents/MacOS/mpv
export function mpvVolume(volume: number): number; // 100 * cbrt(volume / 100)
export interface MpvOptions { volume: number; start?: number; paused?: boolean; stdin?: NodeJS.ReadableStream }
export class Mpv {
    constructor(source: string, opts: MpvOptions); // source '-' with opts.stdin for a pipe
    onExit: (code: number | null) => void;         // once; spawn error gives 1; never after kill()
    readonly ready: Promise<boolean>;              // false if the socket never connects (2s); never rejects
    get position(): number;
    get paused(): boolean;
    readPosition(): Promise<number | undefined>;   // fresh get_property time-pos
    setPaused(paused: boolean): void;
    seek(seconds: number): void;                   // ["seek", s, "absolute+exact"]
    setVolume(volume: number): void;               // UI scale 0-100
    setSpeed(speed: number): void;
    kill(): void;                                  // removes the socket file
}
```

Rules the signatures do not show:
- The file or `-` is the last argument (the checks use `pgrep -f <file>`).
- Socket: `<os.tmpdir()>/sb-<pid>-<n>.sock` (`\\.\pipe\sb-<pid>-<n>` on win32).
- Commands sent before the socket connects are queued and sent in order.
- `position` comes from `observe_property time-pos`: last value plus time since it arrived (at most 0.25s), and `start` before the first event. While paused it is frozen and `time-pos` events are ignored. `seek` sets it at once.
- One `process.on('exit')` handler kills every live instance.

- [ ] **Step 1: Write the failing check.** Generate a 5s sine wav with `resources/ffmpeg`, as `player-check.ts` does. Volume 0.

```ts
assert.strictEqual(mpvVolume(100), 100);
assert.ok(Math.abs(mpvVolume(12.5) - 50) < 1e-9);

const m = new Mpv(wav, { volume: 0 });
let exits = 0; m.onExit = () => exits++;
m.seek(1); m.seek(3);                       // queued before connect: last wins
assert.strictEqual(await m.ready, true);
await sleep(300);
assert.ok(m.position >= 3 && m.position < 3.8);
m.setPaused(true);
const frozen = m.position; await sleep(300);
assert.strictEqual(m.position, frozen);
m.seek(1);
assert.strictEqual(m.position, 1);
m.setPaused(false); await sleep(500);
assert.ok(Math.abs((await m.readPosition())! - 1.5) < 0.4);
m.kill(); await sleep(300);
assert.strictEqual(exits, 0, 'onExit after kill');

// natural end gives 0; missing file gives non-zero; MPV_BIN=/nonexistent gives onExit(1) and ready false
```

- [ ] **Step 2:** Run `npx tsx scripts/mpv-check.ts`. Expected: FAIL, cannot find module `../mpv`.
- [ ] **Step 3:** Implement `mpv.ts`. The IPC protocol is one JSON object per line: send `{command: [...], request_id}`, read replies by `request_id` and `property-change` events.
- [ ] **Step 4:** Run it again. Expected: `mpv-check OK`. Then `npm run typecheck`.
- [ ] **Step 5:** Commit: `feat: add mpv IPC wrapper`

### Task 3: Player on mpv (swap is still a hard cut)

**Files:** Modify `player.ts`, `menu.ts:352-355`, `index.ts`, `scripts/player-check.ts`, `scripts/preview-check.ts`, `scripts/progressive-player-check.ts`

**Interfaces:**
- Consumes: `Mpv`, `mpvBin` from Task 2.
- Produces: `Player`'s public interface unchanged, except `volume` is now a getter/setter that applies to the live process. Private `mpv: Mpv | undefined` replaces `proc`; `launch(offsetSeconds, startPaused)` and `stopProc()` keep their names.

Changes:
- Remove `START_LAG_S`, `canStop`, `killProc`, `wallStart`.
- `position`: `basePos` when waiting or there is no process; else `mpv.position`; 0 when idle.
- `pause`/`resume`/`seek` act on the live process. With no process (after a progressive recovery while paused), keep today's `basePos` + `launch` path.
- A paused `seek` sends at most `duration - 0.2` to mpv, so the file does not end. `position` may report that value.
- `launchPipe` uses `new Mpv('-', { stdin })`. Progressive pause and seek keep today's abort-and-recover code.
- `menu.ts` toast: `` `Volume ${this.player.volume}%` ``.
- `index.ts`: before `Input.init()`, if `mpvBin()` does not exist, print `mpv not found. Run: bash utils/resourceProvision.sh` and exit 1.

- [ ] **Step 1: Update the checks to the new behaviour.**
  - `player-check.ts`: drop the SIGSTOP helpers and `START_LAG` arithmetic. Paused means the process still exists and `position` is frozen. Add:

```ts
// after pause()
assert.ok(alive(wav), 'pause keeps the process');
// 3 pause/resume cycles (200ms each, 600ms paused)
assert.ok(Math.abs(player.position - (Date.now() - t0 - 600) / 1000) < 0.4);
// paused seek past the end
let early = 0; player.play(long, () => early++); await sleep(300); player.pause();
player.seek(999); await sleep(600);
assert.strictEqual(player.state, PlayerState.Paused);
assert.strictEqual(early, 0);
// live volume does not respawn
const pid = () => execFileSync('pgrep', ['-n', '-f', long]).toString();
const before = pid(); player.volume = 0; assert.strictEqual(pid(), before);
```

  - `preview-check.ts` (c): while paused assert `alive(full5) && !alive(clip3)`. (b): wait for `alive(full5) && !alive(clip3)`.
- [ ] **Step 2:** Run `npx tsx scripts/player-check.ts`. Expected: FAIL at `pause keeps the process`.
- [ ] **Step 3:** Make the changes above.
- [ ] **Step 4:** Run `npm test`. Expected: every check prints OK.
- [ ] **Step 5:** Commit: `feat!: play through mpv instead of ffplay`

### Task 4: Crossfade

**Files:** Create `crossfade.ts`; modify `player.ts`, `scripts/preview-check.ts`

**Interfaces:**
- Consumes: `Mpv` from Task 2; `launch`, `stopProc`, `ended` from Task 3.
- Produces:

```ts
export interface Crossfade {
    readonly incoming: Mpv;
    readonly done: Promise<boolean>; // true: `from` killed, incoming at full volume. false: incoming killed, `from` untouched
    setVolume(volume: number): void;
    cancel(): void;                  // kills incoming only
}
export function crossfade(from: Mpv, source: string, volume: number): Crossfade;
```

Algorithm:
1. Start `incoming` with volume 0, paused, `start = from.position + 1`. Await `ready`.
2. Poll `from.readPosition()` every 5ms until it reaches `start` (give up after 3s), then unpause and wait 150ms.
3. Up to 3 times: `offset = incoming - from` from two `readPosition()` calls. Stop if `|offset| < 0.015`. Else speed 1.5 if behind, 0.5 if ahead, for `|offset| * 2` seconds; speed 1; wait 200ms.
4. Fail if `|offset| > 0.1`.
5. 20 steps, 15ms apart: `incoming.setVolume(volume * g)`, `from.setVolume(volume * (1 - g))`, `g = i / 20`. Kill `from`.

Any failed step or `cancel()` resolves `false`.

Player rules:
- Used in two places: `onFull` when the preview is audibly playing, and the progressive `complete` handler when the pipe process is playing. Paused, waiting or no process: `launch` directly, as in Task 3.
- At swap start set `currentSongPath` to the full file. Then every interruption is just a relaunch.
- `stopProc()` cancels a running crossfade, which covers seek, replace and skip. `pause()` during one does `stopProc()` then `launch(position, true)`.
- The old process exiting during a crossfade (preview ran out): `launch` the full file at the current position. Do not call `finishCallback`.
- `done === false`: `launch` the full file at the current position.
- On success `incoming` becomes `this.mpv` and its `onExit` calls `ended`.
- The `volume` setter also calls `crossfade.setVolume`; during the ramp the steps use the new value.

- [ ] **Step 1: Add failing cases to `preview-check.ts`.** `count()` is `pgrep -f <tmp>` line count.

```ts
// (i) crossfade overlaps, then leaves one process; one onFinish
//     after release(full5): await until(() => alive(clip3) && alive(full5), 'overlap');
//     await until(() => !alive(clip3), 'old gone'); assert.strictEqual(count(), 1); after idle: fin === 1
// (j) pause / seek / play() 300ms after release: within 500ms count() === 1 and the survivor is
//     full5 (pause, seek) or full2 (play); fin === 0 at that moment
// (k) release(full10) 2.8s into the 3s clip: clip ends mid-swap; full10 plays, fin === 0, position > 2.5
// (l) p.volume = 0 set during the overlap does not cancel it: one process, full5, fin === 1 at the end
```

- [ ] **Step 2:** Run `npx tsx scripts/preview-check.ts`. Expected: FAIL with `overlap`.
- [ ] **Step 3:** Implement `crossfade.ts` and the player rules.
- [ ] **Step 4:** Run `npm test`. Expected: all OK. Run `preview-check` 3 times in a row to catch timing flakes.
- [ ] **Step 5: Listen.** Run `npm start`, play a song that is not cached, and listen at the swap. The user confirms there is no gap. Add `log('swap:aligned', { offsetMs })` in `crossfade.ts`, so the log (`log.ts`) shows the swap happened and how close it was.
- [ ] **Step 6:** Commit: `feat: crossfade from preview to full file`

### Task 5: Remove ffplay, docs, packaged build

**Files:** Modify `utils/resourceProvision.sh`, `scripts/bench-sources.ts`, `scripts/bench-youtube.ts`, `sources/types.ts:8`, `README.md`, `CLAUDE.md`, `docs/architecture.md`, `docs/progressive-playback.md`, `docs/sources.md`; `utils/compile.sh` only if Step 3 fails

- [ ] **Step 1:** Delete `FFPLAY_URL`, `FFPLAY_SHA256` and its `fetch_zip`; add `rm -f ffplay`. In the benches replace ffplay with `mpvBin()` and `--no-config --no-video --ao=null --length=4 --msg-level=all=error`; rename `ffplayOk`, `ffplayAlive`, `BENCH_FFPLAY` to the mpv names. Do not run the benches against the network.
- [ ] **Step 2:** Update the docs: macOS 15 minimum, `MPV_BIN`, live volume, pause no longer kills the player, `SOUNDBOUND_SIGSTOP` and `SOUNDBOUND_START_LAG` gone, the sequence diagram's swap step. Keep measured ffplay results in `docs/sources.md` and `docs/youtube-spikes.md`; they are history.
- [ ] **Step 3:** `npm run build`, then `codesign --verify --deep dist/resources/mpv.app && dist/resources/mpv.app/Contents/MacOS/mpv --version`. Expected: no codesign output, version line. Run the binary for this Mac in `dist/` and play one song.
- [ ] **Step 4:** Check by hand: no Dock icon or focus change when a song starts; media keys and the Now Playing panel still control the app.
- [ ] **Step 5:** `grep -rni ffplay --include='*.ts' --include='*.sh' . | grep -v node_modules` returns nothing; `npm test` passes.
- [ ] **Step 6:** Commit: `chore: remove ffplay, update docs`
