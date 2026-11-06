# Non-YouTube music sources (spike)

Measured 2026-11-06 from one macOS machine, sequential requests (>=1s apart), no YouTube access. Reproduce with `npx tsx scripts/bench-sources.ts` (env: `BENCH_SOURCES`, `BENCH_QUERIES`, `BENCH_GAP_MS`, `BENCH_FFPLAY=0`, `BENCH_OUT`, `JAMENDO_CLIENT_ID`; exits 0 offline). Implementations: `sources/<name>.ts`, shared helpers in `sources/http.ts` (8s `AbortSignal.timeout`, errors are `Error("<source>: ...")`).

Definitions: **right** = top hit is the requested track (same song; a different performer of a public-domain piece like Bach counts; remix/edit/cover/live = not right). Verdicts were checked by hand against the printed top hits, not only the word-overlap heuristic in the script (which over-counts remixes with unusual suffixes, e.g. "(The GRiZ Switch)"). **playable** = right AND plain Node `fetch` with `Range: bytes=0-1048575` returns 200/206 with real audio (not an HLS playlist). **ffplay** = `resources/ffplay` survives 4s. Latency = time of `search()` only (for IA and SoundCloud this already includes the stream URL; Audius/Deezer/iTunes return the URL in the same response).

## Summary

| Source | Status | Key / terms | Median ms | Right | Playable (Range GET) | ffplay on right | Role |
|---|---|---|---|---|---|---|---|
| Deezer preview | works | keyless public search API | 163 | 9/10 | 9/10 | 9/10 | instant 30s preview |
| iTunes preview | works | keyless Search API | 345 | 8/10 | 8/10 | 8/10 | preview backup |
| SoundCloud (yt-dlp `scsearch4:`) | works | no key; yt-dlp pinned | 1675 | 6/10 | 2/10 | 6/10 | full-length fallback |
| Internet Archive | works | keyless, public | 1763 | 4/10 | 4/10 | 4/10 | long-tail fallback only |
| Audius | works | keyless, `app_name` param | 816 | 2/10 | 2/10 | 2/10 | niche (remixes/indie) |
| Openverse audio | works, slow | keyless, anon rate limit | 4510 | 1/10 | 1/10 | 1/10 | not useful |
| Jamendo | untested | free `client_id` required | n/a | n/a | n/a | n/a | needs key |
| Bandcamp | dropped | pinned yt-dlp has no search extractor (only album/user/weekly) | n/a | n/a | n/a | n/a | dropped |

## Per-source notes

**Deezer preview** (`sources/deezer.ts`, `DeezerPreviewSource`): `GET api.deezer.com/search?q=&limit=1` returns `preview` (30s MP3, cdn URL, Range works, 1-6 MB/s). 140-290 ms. Best coverage and by far the fastest: the right track for 9/10 (Nina Simone hit was an "Austin Millz Remix"; Bach was Jamie Dupuis, acceptable). Hits have `durationSec: 30`. Fragility: preview URLs are signed CDN links (expiry not measured; fetch right before playing), API terms are intended for apps that link back to Deezer, previews are promotional only. NOT good for: full songs.

**iTunes preview** (`sources/itunes.ts`): `itunes.apple.com/search?media=music&entity=song&limit=1`, `previewUrl` is a 30s m4a, 275-610 ms, 3-10 MB/s. 8/10 right (Creep hit was Radiohead's acoustic version; Bad Bunny and "lofi hip hop" wrong). Same role as Deezer: second opinion for previews. Fails on Latin urban and generic mood queries more than Deezer.

**SoundCloud via yt-dlp** (`sources/soundcloud.ts`): `yt-dlp --print ... scsearch4:<q>` with `--ignore-errors --max-downloads 1`. `scsearch1:` fails on 4/10 queries ("This video is DRM protected": major-label Go+ tracks), hence searching 4 and taking the first non-DRM entry; those fallbacks are then often edits/remixes (Daft Punk Westend Edit, Bad Bunny DJ edit, Nina Simone GRiZ Switch). `--print url` does print a direct stream URL. For uploads that have a progressive format (`http_mp3_128`: Radiohead Creep, Adele Hello) it is a plain 128 kbps MP3 that Range-fetches fine (206, 2.7-6 MB/s). For most other tracks only HLS is offered (`url` is an m3u8, plain GET returns a playlist, 0.1 MB/s "speed" is just the playlist size); ffplay plays HLS fine, so `ffplay` works 6/10 but `Fetcher.fetchStream`-style Range GET does not. Latency 1.3-2.9 s (about half of YouTube extraction). Needs yt-dlp spawn per query. Quality: mostly right tracks for non-major content; official label uploads (Because Music Justice, Radiohead, Adele) appear. Beatles hit was a podcast (wrong). Terms: yt-dlp uses SoundCloud's public web client id; no official sanction, can break on client_id rotation.

**Internet Archive** (`sources/internetarchive.ts`): `advancedsearch.php` (sorted by downloads) then `metadata/<id>` to pick an mp3, `download/<id>/<file>` URL; 2 requests, 1.3-7.6 s. Plain Range GET works (206, ~0.4 MB/s, slow; it is IA's CDN). 4/10 right, and the "right" hits (Adele - Hello, Bad Bunny, Bach/Yo-Yo Ma, a lofi mix) are user-uploaded rips of commercial material or YouTube audio, which is legally dubious and could vanish; Radiohead Creep was a live Hub recording (not counted). Genuinely suited to public domain/netlabel/etree/78rpm material. Gotcha found: **a UA containing an e-mail address (`...; user@host)`) made archive.org return HTTP 400**; the shared UA has no address. Also `sort[]`/`fl[]` brackets must be percent-encoded.

**Audius** (`sources/audius.ts`): `api.audius.co` returns host list, `/v1/tracks/search?query=&app_name=` on a random host (580-1300 ms), stream via `/v1/tracks/{id}/stream?app_name=` which 302-redirects to a content node (plain Range GET follows it, 206, ~0.6 MB/s, ffplay ok). All 10 queries returned a playable URL, but top hits are community uploads: covers (Creep, Hello, Feeling Good), remixes (Justice Genesis remix, Burial "Rebury"), a mash-up (Daft Punk), Bach Suite No. 6 instead of No. 1, a Beatles cover-like upload. Only Bad Bunny (a re-upload of the original) and the generic lofi query count as right. Great for DJ edits/electronic scene, bad for "the song everyone knows". Re-uploads of copyrighted songs may disappear.

**Openverse** (`sources/openverse.ts`, extra 1): `api.openverse.org/v1/audio/?q=` anonymous works but 2.8-7.7 s and 5/10 queries returned nothing; hits are CC loops/covers (Creep "ensaio" cover, a dubstep loop for Burial). Only the lofi query was right. Not worth including; kept as evidence. Burial hit played in ffplay=false (0.08 MB/s host).

**Jamendo** (`sources/jamendo.ts`): API v3 `tracks/?client_id=...&search=` requires a client_id registered at devportal.jamendo.com. No public test key is documented and I did not borrow one. The class reads `JAMENDO_CLIENT_ID` and throws a clear error without it; the bench skips it. Untested. Catalogue is independent CC music only (none of the test tracks except maybe lofi/Bach-like instrumentals would exist); free API tier is non-commercial, commercial use needs a Jamendo licence.

**Bandcamp**: dropped. Pinned yt-dlp lists only `Bandcamp`, `:album`, `:user`, `:weekly` (no search); Bandcamp has no public API, scraping its search page is against its terms.

**Not evaluated**: Free Music Archive (public API was shut down years ago; I did not verify a replacement), ccMixter (CC remix community, off-topic for these queries).

## Raw per-query numbers (ms = search time; status/MB/s = Range GET of 1 MiB; ff = ffplay 4s)

Verdict column is the hand-checked verdict. R = right, X = wrong, C = cover/remix/edit/live, - = none.

| Source | Query | ms | Verdict | Top hit | Range | MB/s | ff |
|---|---|---|---|---|---|---|---|
| audius | radiohead creep | 1293 | C | Mozatronic - Creep (Radiohead Cover v1) | 206 | 0.53 | ok |
| audius | daft punk around the world | 831 | C | patomontoya - Cold Heart x Around the World mashup | 206 | 0.68 | ok |
| audius | justice genesis | 691 | C | Synymata - Justice - Genesis (Remix) | 206 | 0.58 | ok |
| audius | adele hello | 854 | C | Vivaswan - Hello - Adele (Cover) | 206 | 0.39 | ok |
| audius | bad bunny tití me preguntó | 666 | R | Mrjblockdag - Bad Bunny - Titi Me Preguntó | 206 | 0.60 | ok |
| audius | bach cello suite no 1 | 649 | X | Blue House Productions - Prelude from Cello Suite No. 6 | 206 | 0.54 | ok |
| audius | lofi hip hop | 816 | R | Lofi Army - Vibes Relaxing Japanese Lofi Hip Hop | 206 | 0.61 | ok |
| audius | burial archangel | 582 | C | Blood Klotz - Burial - Archangel (Rebury) | 206 | 0.62 | ok |
| audius | nina simone feeling good | 853 | C | Carola - Feeling Good cover Nina Simone | 206 | 0.64 | ok |
| audius | the beatles let it be | 778 | C | Lightdance Sound - Let It Be - The Beatles (likely cover) | 206 | 0.90 | ok |
| soundcloud | radiohead creep | 1464 | R | Radiohead - Creep | 206 | 2.70 | ok |
| soundcloud | daft punk around the world | 1566 | C | Westend - Daft Punk Around the World (Westend Edit) | 200 HLS | - | ok |
| soundcloud | justice genesis | 2878 | R | Because Music - Justice - Genesis | 200 HLS | - | ok |
| soundcloud | adele hello | 1675 | R | Adele - Hello | 206 | 6.43 | ok |
| soundcloud | bad bunny tití me preguntó | 1266 | C | DJ Zzkai - Titi Me Pregunto (Edit) | 200 HLS | - | ok |
| soundcloud | bach cello suite no 1 | 1344 | R | Anthony Joseph Lanman - Bach Cello Suite No. 1 Prelude | 200 HLS | - | ok |
| soundcloud | lofi hip hop | 1332 | R | nigeldelviero - Chill Study Beats - Lofi Hip Hop Mix | 200 HLS | - | ok |
| soundcloud | burial archangel | 1875 | R | trashpixels - Burial-Archangel (unofficial upload) | 200 HLS | - | ok |
| soundcloud | nina simone feeling good | 2144 | C | SwitchVp - Feeling Good (The GRiZ Switch) | 200 HLS | - | ok |
| soundcloud | the beatles let it be | 1894 | X | thebeatles - Let It Be... Naked Podcast 1/5 | 200 HLS | - | ok |
| internetarchive | radiohead creep | 1286 | C | Radiohead - creep (live hub recording) | 206 | 0.44 | ok |
| internetarchive | daft punk around the world | 1571 | X | Various - Tokyo Bass - Around The World | 206 | 0.45 | ok |
| internetarchive | justice genesis | 7579 | X | Al-Faatihah | 206 | 0.31 | ok |
| internetarchive | adele hello | 1504 | R | Adele Hello (Audio) (YouTube rip) | 206 | 0.30 | ok |
| internetarchive | bad bunny tití me preguntó | 1732 | R | Bad Bunny - Tití Me Preguntó (YouTube rip) | 206 | 0.38 | ok |
| internetarchive | bach cello suite no 1 | 1873 | R | Bach Cello Suite No. 1 Prelude (Yo Yo Ma) | 206 | 0.47 | ok |
| internetarchive | lofi hip hop | 1709 | R | Lofi Beats Radio Episode 10 (EP) | 206 | 0.32 | ok |
| internetarchive | burial archangel | 2184 | - | none | - | - | - |
| internetarchive | nina simone feeling good | 1763 | X | Good Times (Original English Mix) | 206 | 0.44 | ok |
| internetarchive | the beatles let it be | 3277 | X | Old Time Radio - The Can't Be So Matter | 206 | 0.47 | ok |
| deezer-preview | radiohead creep | 192 | R | Radiohead - Creep | 206 | 4.14 | ok |
| deezer-preview | daft punk around the world | 154 | R | Daft Punk - Around the World | 206 | 3.45 | ok |
| deezer-preview | justice genesis | 148 | R | Justice - Genesis | 206 | 3.55 | ok |
| deezer-preview | adele hello | 143 | R | Adele - Hello | 206 | 4.95 | ok |
| deezer-preview | bad bunny tití me preguntó | 192 | R | Bad Bunny - Tití Me Preguntó | 206 | 4.75 | ok |
| deezer-preview | bach cello suite no 1 | 285 | R | Jamie Dupuis - Bach Cello Suite No.1 (Prelude) | 206 | 1.74 | ok |
| deezer-preview | lofi hip hop | 153 | R | Lil HAMU - Lofi Hip Hop | 206 | 0.97 | ok |
| deezer-preview | burial archangel | 163 | R | Burial - Archangel | 206 | 5.52 | ok |
| deezer-preview | nina simone feeling good | 260 | C | Nina Simone - Feeling Good (Austin Millz Remix) | 206 | 1.90 | ok |
| deezer-preview | the beatles let it be | 138 | R | The Beatles - Let It Be (Remastered 2009) | 206 | 6.66 | ok |
| itunes-preview | radiohead creep | 609 | R | Radiohead - Creep (Acoustic) | 206 | 4.38 | ok |
| itunes-preview | daft punk around the world | 415 | R | Daft Punk - Around the World | 206 | 7.83 | ok |
| itunes-preview | justice genesis | 275 | R | Justice - Genesis | 206 | 6.36 | ok |
| itunes-preview | adele hello | 286 | R | Adele - Hello | 206 | 7.72 | ok |
| itunes-preview | bad bunny tití me preguntó | 543 | X | William Sun Petrus - Tití Me Preguntó | 206 | 7.08 | ok |
| itunes-preview | bach cello suite no 1 | 301 | R | Yo-Yo Ma - Cello Suite No. 1, I. Prélude | 206 | 3.17 | ok |
| itunes-preview | lofi hip hop | 355 | X | Domknowz - Lofi | 206 | 9.28 | ok |
| itunes-preview | burial archangel | 308 | R | Burial - Archangel | 206 | 4.17 | ok |
| itunes-preview | nina simone feeling good | 297 | R | Nina Simone - Feeling Good | 206 | 8.46 | ok |
| itunes-preview | the beatles let it be | 345 | R | The Beatles - Let It Be | 206 | 9.67 | ok |
| openverse | radiohead creep | 5880 | C | Spinning - Creep (Radiohead cover) | 206 | 1.54 | ok |
| openverse | daft punk around the world | 4510 | - | none | - | - | - |
| openverse | justice genesis | 3317 | - | none | - | - | - |
| openverse | adele hello | 2884 | - | none | - | - | - |
| openverse | bad bunny tití me preguntó | 3030 | - | none | - | - | - |
| openverse | bach cello suite no 1 | 7668 | ? | Philip Milman orchestral piece (title garbled, unverified) | 206 | 1.63 | ok |
| openverse | lofi hip hop | 5205 | R | Berool - Summer Breeze Whispers - Chill Lofi Hip Hop | 206 | 1.88 | ok |
| openverse | burial archangel | 4114 | X | CmdRobot - Dark glitchy Dubstep Loop | 206 | 0.08 | FAIL |
| openverse | nina simone feeling good | 2805 | - | none | - | - | - |
| openverse | the beatles let it be | 5144 | X | Linda Bruner - Don't Let Me Down | 206 | 1.74 | ok |

(Table is from two bench runs: all sources first, then SoundCloud and Internet Archive re-run after fixing the DRM fallback and the UA/encoding bug. The audius median is 816 ms.)

## Recommendation

1. **Instant preview (race first):** Deezer preview (median 163 ms, 9/10 right), with iTunes preview as a parallel second if Deezer returns nothing or errors. Start playing the 30s clip immediately (no extraction wait) and splice to the full track when it is ready. `durationSec: 30` marks it as a preview. This is the one thing that makes "music starts fast" true regardless of YouTube.
2. **Full-length fast path:** SoundCloud (1.3-2.9 s, about 2x faster than yt-dlp YouTube, no 403 dead-URL problem seen) as the first full-track candidate raced against YouTube. Use ffplay (or yt-dlp download) for HLS results; only 2/10 give a plain Range-fetchable MP3, so a `Fetcher.fetchStream` integration must handle HLS by handing the URL to ffmpeg, or by falling back to `webUrl` with yt-dlp.
3. **Fallback on failure:** SoundCloud, then Internet Archive for long-tail/public-domain material, Audius for DJ/remix/indie queries. Treat IA's "right" hits skeptically (they are user rips, can be removed).
4. **Not worth integrating:** Openverse (slow, empty), Bandcamp (no search), Jamendo unless the user supplies a key and wants CC-only music.

What each is NOT good for: Deezer/iTunes: full tracks; SoundCloud: major-label tracks (DRM, falls to edits) and plain-GET streaming; IA: mainstream studio tracks; Audius: canonical versions; Openverse: anything popular.

Blockers: Jamendo untestable without a `client_id`; Deezer preview URL expiry and SoundCloud client_id stability not measured long-term; results are from one run per query, from one network location.
