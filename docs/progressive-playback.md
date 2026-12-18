# Progressive playback

## Implemented behavior

`Fetcher.fetchStream` already downloads full audio with HTTP range requests in 1,000,000-byte chunks, up to three requests at a time. It writes the chunks at their final offsets in a `.part` file and renames the file only after the download succeeds. `Player` starts `ffplay` only after that file is complete (or starts a short preview and swaps to the full file later).

Progressive playback is enabled with `SOUNDBOUND_PROGRESSIVE=1`. For full, non-HLS URLs, `Fetcher.progressiveFile` verifies the initial byte range, streams ordered chunks into an `ffplay` stdin pipe, and writes the same bytes to a temporary file. The file is renamed into the cache only after every range succeeds. Playback then switches to the completed seekable file.

If the initial range fails, the existing preview/download path is used. If a later chunk fails, the player falls back to the normal full download and resumes from its current position. Pause and seek abort the pipe and use the full-file fallback before playback resumes. Queue look-ahead continues to prepare complete files, and it can wait on an in-progress progressive cache fill for the same track.

The feature remains opt-in because source behavior and pipe handoff have not yet been measured with live playback. It is not used for partial YouTube URLs or HLS sources.

## Constraints from measurements

- `youtubei.js` URLs marked `partial` expose only the first ~1 MB. They can provide a preview, but cannot supply the remainder of a song.
- Some freshly resolved YouTube URLs fail after the resolver's 1-byte probe. Playing them directly can stop almost immediately.
- SoundCloud may return HLS (`.m3u8`), which cannot use the current byte-range downloader.
- A pipe is sequential. It does not support the player's current seek and restart-on-resume behavior unless playback can fall back to a complete local file.

## Remaining work

- Playback starts before the full file is downloaded for a tested range-capable source.
- `scripts/progressive-check.ts` covers chunk ordering, ignored ranges, cancellation, disk errors, and mid-transfer disconnects with a local fake server.
- `scripts/progressive-player-check.ts` covers pause and seek recovery using a silent local audio file.
- Failed progressive playback falls back without duplicate `onFinish`, restarting at zero unexpectedly, or leaving a partial file that looks cached.
- Pause, seek, skip, and queue replacement need playback checks during both streaming and file-backed playback.
- Run `scripts/bench-progressive.ts` against a few real sources and repeat enough times to compare first-range and preview readiness against full-download time. It measures byte readiness, not audible latency or fallback rate.

## Initial live benchmark

Two one-query runs (`radiohead creep`, `adele hello`) selected SoundCloud after the default YouTube result was marked partial. Both returned a 476,055-byte asset, which fits in one 1 MB range. First-range times were 62 ms and 914 ms; cache completion took 63 ms and 919 ms. The current preview was ready in 305 ms and 325 ms; full-file downloads in separate cache directories took 36 ms and 32 ms. These single runs are noisy, and the short assets do not demonstrate a multi-chunk playback benefit. Keep the feature opt-in and use the benchmark on larger full-length range sources before considering a default change.

## Other high-value improvements

- Add structured timings for resolve, first byte, first audio, download completion, and source fallback.
- Add cancellation signals to resolver, downloader, and queue preparation so skipped items stop consuming network and disk.
- Consolidate cache metadata and validate completed files before reuse; version the cache when the `Track` shape changes.
- Reconcile the user docs with current behavior: README describes wav caching, while the fetcher selects compressed formats and multiple audio extensions.
- Add explicit source attribution and selectable search results where top-hit matching is uncertain; a word-overlap check cannot distinguish canonical releases from edits or covers reliably.
