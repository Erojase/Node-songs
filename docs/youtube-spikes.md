# YouTube spikes: yt-dlp nightly vs pinned, and youtubei.js

Measured 2026-11-06 from one macOS machine, one network. Sequential requests, >=2 s between extractions.
Extractions used: 16 (yt-dlp A/B) + 22 (youtubei.js) = 38 of 40. No throttling or bot-check errors were seen.
Reproduce with `scripts/bench-youtube.ts` (modes and env vars in its header). It is not part of `npm test`.

Queries everywhere: "radiohead creep", "daft punk around the world", "justice genesis", "adele hello".
"Alive" = plain Node `fetch` with `Range: bytes=0-1048575` returns 206. "Dead" = 403.

## Task 1: pinned 2026.10.26 vs nightly 2026.11.04.232659

Nightly zip sha256 matched `SHA2-256SUMS` (2a4971ba...592b5f). Warm-up took 12.9 s and is not counted.
Both builds ran with `-f 'bestaudio[ext=m4a]/bestaudio' --no-check-formats --no-cache-dir --extractor-args youtube:player_client=web_embedded`.

Changelog check: the nightlies after the pin (10.29, 11.04) contain no YouTube changes. They hold only build, CI and pytest changes.
The last YouTube-related entries are 2026.10.21 (`tv_samsung` client added and made default, Safari UA for `web_embedded`), which the pin already includes.
So there was no new client to try on nightly, and I spent no extractions on one.

Raw runs, interleaved P,N per query. "fmt-err" means yt-dlp exited with `Requested format is not available`.

| run | query | pinned | nightly |
|---|---|---|---|
| 0 | creep | 4010 ms, 206 | 3533 ms, 403 |
| 0 | around the world | 3844 ms, 206 | 3660 ms, 403 |
| 0 | genesis | fmt-err | 3265 ms, 206 |
| 0 | hello | 3753 ms, 403 (id zfEV8Z3tnkw) | 3601 ms, 403 (id YQHsXMglC9A) |
| 1 | creep | fmt-err | 3488 ms, 403 |
| 1 | around the world | 3816 ms, 206 | fmt-err |
| 1 | genesis | 3240 ms, 206 | 3297 ms, 206 |
| 1 | hello | 3536 ms, 403 | 4078 ms, 403 |

| build | median extract (successful runs) | alive | dead | fmt-err |
|---|---|---|---|---|
| pinned | 3753 ms (n=6) | 4 | 2 | 2 |
| nightly | 3533 ms (n=7) | 2 | 5 | 1 |

Dead-URL rate: pinned 2/6 = 33%, nightly 5/7 = 71%. Counting fmt-err as failure, usable URLs are pinned 4/8 and nightly 2/8.
Fresh finding: `Requested format is not available` happens in about 3 of 16 runs on both builds.
The current `Fetcher.extract` already falls back to the default client when this happens, so it is handled.

Verdict: do not switch the pin. This is weak evidence. With n=8 per arm the difference (4 vs 2 usable) is well inside noise: Fisher exact p is about 0.6.
The nightly looks worse here, but the changelog gives no mechanism, and "dead" looks driven by the video and server rather than the build.
Latency is identical within noise (about 3.5 to 3.8 s). Nightly gives no measured benefit.
Pinned stays reproducible, while nightly means a moving target and re-verifying sha256 on every update.
Nightly would only be worth revisiting if YouTube breaks the pin, since nightlies get breakage fixes first.

## Task 2: youtubei.js 18.3.0

### Setup and compatibility

- It is ESM-only (`"type":"module"`, exports map with `node` / `import` only). This repo is commonjs under `tsx`.
- It loads with `await import('youtubei.js')`, which works under tsx on Node 22.21. Static `import` is not needed.
- `tsc` (module commonjs, node10 resolution) cannot see its types because it ignores the `exports` map. I typed the module as `any`, and `npx tsc --noEmit` is clean.
- Pitfall: it ships NO JS evaluator for n/sig deciphering. Without one, `decipher` throws `To decipher URLs, you must provide your own JavaScript evaluator`.
  I set `Platform.shim.eval = (data) => new Function(data.output)()`.
  This runs YouTube's own player.js unsandboxed. A vm or isolated-vm would be safer, and is noted in a `ponytail:` comment.
- It is a large dependency, and the player.js fetch and analysis happens on the first call: roughly 0.7 s extra, so about 1.6 s total.
  The library caches the player in memory only (not on disk) unless a cache is configured.
- Implementation: `sources/youtubei.ts` (`YoutubeiSource implements Source`). It runs `search` (WEB client, video type) and `getBasicInfo(id, {client})`.
  It then picks the audio-only adaptive format (itag 140 first, else the highest bitrate) and calls `format.decipher(session.player)`.

### Client matrix (one query, "radiohead creep", 1 extraction each; default WEB tried via the 4-query run)

| client | result |
|---|---|
| WEB (default) | formats arrive with no `url` (SABR/PO-token required). `No valid URL to decipher` on 4/4 queries |
| ANDROID | no URL (`No valid URL to decipher`) |
| IOS | URL itag 140, 206 alive, 1371 ms |
| YTMUSIC | URL itag 140, 206 alive, 1354 ms |
| ANDROID_VR | URL itag 140, 206 alive, 1581 ms |
| MWEB | URL itag 140, but 403 dead |
| TV | no audio URL |
| WEB_EMBEDDED, TV_EMBEDDED | "This video is unavailable" (for this video) |

PO tokens and visitor data: the library creates visitor data itself (the Innertube session). It does NOT generate PO tokens, because it has no BotGuard.
WEB and ANDROID need a PO token or SABR and fail without one. IOS, YTMUSIC and ANDROID_VR currently work without a PO token, but that is the fragile part and may break at any time.
Sources I did not test and cannot confirm: it may also work with an externally supplied `po_token`.

### ANDROID_VR, 4 queries x 2 runs

`resolveMs` is the full time from `search()` call to a usable deciphered streamUrl. That includes the search request and the player fetch. The very first call also includes library init.

| run | query | resolve ms | fetch Range | 1 MB dl ms | ffplay on URL | ffplay on 1 MB chunk file |
|---|---|---|---|---|---|---|
| 0 | creep | 1585 (incl. init) | 206 | 137 | dead (403) | alive 4 s |
| 0 | around the world | 1017 | 206 | 113 | dead (403) | alive |
| 0 | genesis | 854 | 206 | 325 | dead (403) | alive |
| 0 | hello | 904 | 206 | 106 | dead (403) | alive |
| 1 | creep | 702 | 206 | 112 | dead (403) | alive |
| 1 | around the world | 896 | 206 | 136 | dead (403) | alive |
| 1 | genesis | 848 | 206 | 110 | dead (403) | alive |
| 1 | hello | 602 | 206 | 127 | dead (403) | alive |

Median resolve: 875 ms. Dead-URL rate for bounded-Range fetch: 0/8, versus 33% pinned and 71% nightly (n=8 each; weak, but 8/8 vs 4/8 is meaningful).
Bounded 1 MB download takes about 110 to 140 ms, or roughly 8 MB/s.

Important: ffplay directly on an ANDROID_VR URL ALWAYS fails with `Server returned 403 Forbidden`.
A diagnostic (1 extraction) showed this client's URLs return 403 for requests with no Range header and for open-ended `bytes=0-`.
Bounded ranges (`bytes=0-1048575`) return 206, with any User-Agent. ffplay sends no bounded range, so it fails, and changing its `-user_agent` did not help.
The app's `Fetcher.fetchStream` already downloads with bounded 10 MB ranges and then plays the file, so this is compatible.
Playing a stream URL directly in ffplay (any path that skips Fetcher) will not work with this client.

## Comparison

| | pinned yt-dlp | nightly yt-dlp | youtubei.js (ANDROID_VR) |
|---|---|---|---|
| median time to URL | ~3.75 s | ~3.5 s | ~0.9 s |
| usable URL rate (n=8) | 4/8 (+2 dead, +2 fmt-err) | 2/8 | 8/8 |
| search included | yes | yes | yes |
| long-term stability | proven, patched by upstream | same, moving target | depends on VR client without PO token; library churn |

## Caveats

- Single machine, single IP, a short time window, and 4 videos only. YouTube changes client policy often, so these numbers may not hold tomorrow.
- yt-dlp dead rate varies by video, not only by build. "Adele hello" was dead on both builds in both runs but alive via youtubei.
- The yt-dlp `adele hello` runs picked different video ids in some runs (search ranking varies).
- The ANDROID_VR client's playable URLs could be rate-limited or restricted per IP and per visitor; unknown at scale.
- ffplay results above use `-volume 0`; "alive" means it survived 4 s.

## Recommendation

1. Primary: youtubei.js with ANDROID_VR, falling back through IOS then YTMUSIC if a client returns no URL or a dead URL. It is about 4x faster and 8/8 usable in this test, and playback must go through the bounded-Range `Fetcher.fetchStream` path.
2. Fallback: the pinned yt-dlp (web_embedded), which is the existing path, then yt-dlp download. Do not switch to nightly; it showed no benefit.
3. Keep the pin as a safety net because the VR client can lose PO-token exemption at any time. Treat a youtubei.js failure as a cue to fall back, not as an error shown to the user.
4. Before productionizing: add a disk-cached player, a sandboxed evaluator, and a re-run of this bench over a larger sample (at least 20 videos, spread over several hours).
