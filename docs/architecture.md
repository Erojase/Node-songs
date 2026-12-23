# Architecture

Data flows top to bottom: keys → UI → queue → player → fetcher → resolver → sources.

```mermaid
flowchart TD
    KB([Keyboard]) --> Input["Input<br/>input.ts"]
    HK["Hotkeys<br/>hotkeys.ts · Ctrl+Alt+Space"] -->|play/pause| Player
    Input --> Menu["Menu<br/>menu.ts + ui.ts"]
    Menu <-->|save / list| Playlist["Playlist<br/>playlist.ts · playlists/*.json"]
    Menu -->|add · playNow · next| Queue["Queue<br/>queue.ts<br/>look-ahead 3, one at a time"]
    Queue -->|playQuery · playPrepared · prepare| Player["Player<br/>player.ts<br/>state machine · preview→full crossfade"]
    Player -.->|onChange → refresh| Menu
    Player -->|spawn| Mpv[["mpv · JSON IPC<br/>mpv.ts · resources/mpv.app"]]
    Player -->|resolve · ensureFile · preview · progressiveFile| Fetcher["Fetcher<br/>fetcher.ts<br/>cache · 1MB×3 chunks"]
    Player -->|currentTrack · position| LyricsView["Lyrics screen<br/>menu.ts<br/>line highlight"]
    LyricsView -->|metadata lookup · LRC parse| Lyrics["LRCLIB client<br/>lyrics.ts"]
    Fetcher <--> Cache[("temp/audio<br/>search-cache.v4.json · id.m4a")]
    Fetcher -->|download fallback| YtDlp[["yt-dlp<br/>resources/ (onedir)"]]
    Fetcher -->|resolve · preview| Resolver["Resolver<br/>resolver.ts<br/>hedged race · probe · breaker · match check"]

    subgraph Full["Full track (raced)"]
        YTI["youtubei.js ~1s<br/>first ~1MB only"]
        SC["SoundCloud +1.5s"]
        YTD["yt-dlp YouTube +3s"]
    end
    subgraph Last["Last resort (match-checked)"]
        AU[Audius]
        IA[Internet Archive]
        JA["Jamendo (key)"]
    end
    subgraph Prev["Instant preview 30s"]
        DZ[Deezer]
        IT[iTunes]
    end
    Resolver --> Full
    Resolver --> Last
    Resolver --> Prev
```

## Starting a cold song

```mermaid
sequenceDiagram
    participant Q as Queue
    participant P as Player
    participant F as Fetcher
    participant R as Resolver
    Q->>P: playQuery(song)
    P->>F: resolve(query) then ensureFile
    F->>R: resolve (youtubei ~1s, others hedged)
    Note over P: full file not ready after 1.5s
    P->>F: preview(query)
    F-->>P: ~62s clip (youtubei first MB) or 30s Deezer clip
    P->>P: play clip (sound at ~2s)
    F->>F: full file via yt-dlp (~8s)
    F-->>P: full file ready
    P->>P: crossfade from clip to full file at the same position
```

Why the split between preview and download is needed: see `docs/youtube-spikes.md` (youtubei.js URLs only serve the first ~1MB over plain HTTP) and the "Things that are easy to get wrong" section of `CLAUDE.md`.

Progressive playback is opt-in with `SOUNDBOUND_PROGRESSIVE=1`; full range-capable sources are piped to `mpv` while the cache file is assembled. Partial and HLS URLs use the existing path. See [`docs/progressive-playback.md`](progressive-playback.md).

For the proposed opt-in progressive playback design, source constraints, recovery behavior, and completion criteria, see [`docs/progressive-playback.md`](progressive-playback.md).
