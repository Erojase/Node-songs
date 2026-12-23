# Replace ffplay with mpv

## Intent
The swap from the preview clip to the full file has an audible stop and start. ffplay cannot change volume while running, so it cannot fade. mpv can, through its JSON IPC socket.

## Goals
- The preview-to-full swap is a crossfade with no audible gap. A spike with two mpv instances was judged "perfect" by the user.
- ffplay is removed completely. There is no fallback player.

## Non-goals
- Gapless or crossfaded transitions between different songs.
- New player features or UI changes, except those listed under "Behaviour that changes".
- Changing how songs are resolved or downloaded.

## Decided by the user
- Migrate from ffplay to mpv.
- Requiring macOS 15 or newer is acceptable.

## Design (Claude's calls unless listed above)

### Shipping mpv
- Use the official release v0.42.0, asset `mpv-v0.42.0-macos-15-{arm,intel}.zip`, picked by `uname -m`.
  - arm sha256: `be1b8d2445e6880860869c080b8710dee189721f1fa4689840db6a2c10d7be69`
  - intel sha256: `2d2f34350ff844b6014c35f21ca142937275e19c0c673150a8564fcd2f3bfa14`
- The zip holds `mpv.tar.gz`, which holds `mpv.app`. Install it as `resources/mpv.app`. The binary is `Contents/MacOS/mpv`, with libraries in `Contents/MacOS/lib`.
- `MPV_BIN` overrides the path, like `YTDLP_BIN`.
- `resourceProvision.sh` drops ffplay. `ffmpeg` stays.
- One bundled dylib references `/opt/homebrew/opt/molten-vk/lib/libMoltenVK.dylib`. The arm64 binary still played a test tone (`--no-video --ao=null`) with `sandbox-exec` denying all reads under `/opt/homebrew`, so audio playback does not need it. The Intel build is not tested.

### Player
- `Player` keeps its public interface and its `onFinish` rule: natural end only, never on pause, replace, seek or kill.
- One mpv process per playback. It exits at the end of the file, as ffplay did with `-autoexit`.
- Flags: `--no-config --no-video --no-terminal --input-ipc-server=<socket>`. mpv must not claim media keys or macOS Now Playing (`--input-media-keys=no --media-controls=no`), because `platform/nowplaying.ts` owns them.
- The IPC client is a small new module using `net`. No new dependency.
- `position` stays a synchronous getter, fed by observing `time-pos`. `START_LAG_S` and `SOUNDBOUND_START_LAG` are removed.
- Pause, resume and seek are IPC commands on the live process. `SOUNDBOUND_SIGSTOP` is removed.
- Volume changes apply immediately. mpv's volume curve is cubic (gain = (v/100)^3), so send `100 * cbrt(volume/100)` to keep the current loudness per step.

### Crossfade swap
Used when the full file replaces the preview, and when the finished file replaces a progressive pipe. Starting values come from the spike:
1. Start the new mpv paused and muted, at the old position plus 1s.
2. Unpause it when the old player reaches that position.
3. While muted, correct the offset by running it at speed 1.5 or 0.5, up to 3 passes, until under 15ms.
4. Ramp linearly in amplitude over 300ms in 20 steps (the two signals are the same recording), then kill the old one.

- Pause, seek, skip or replacement during a swap cancels it: exactly one process survives, or none.
- If the preview already ended, or the new player cannot be aligned or reached, start the full file directly as today.
- A full file from a different source can be a different recording. The fade softens that but cannot align it.

### Progressive playback
mpv reads the pipe from stdin. Pause and seek keep today's behaviour (abort the pipe, finish the file, resume from the file), except that the file playback then uses IPC.

## Behaviour that changes
- The toast "applies from the next song" goes away.
- macOS 15 is the minimum.

## Also update
`scripts/player-check.ts` (no `START_LAG` arithmetic), `preview-check.ts`, `progressive-player-check.ts`, the bench scripts that call ffplay, `utils/compile.sh` if copying `mpv.app` breaks symlinks or signatures, `README.md`, `CLAUDE.md`, `docs/architecture.md`, `docs/progressive-playback.md`, `docs/sources.md`.

## Success
- `npm test` passes, with new assertions: live volume, pause keeps the process, a swap leaves one process and fires `onFinish` once, cancel during swap.
- The user hears no gap at a real preview swap.
- A packaged build from `npm run build` plays audio.
