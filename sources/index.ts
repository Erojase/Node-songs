import { Candidate, Resolver } from '../resolver';
import { AudiusSource } from './audius';
import { DeezerPreviewSource } from './deezer';
import { InternetArchiveSource } from './internetarchive';
import { ItunesPreviewSource } from './itunes';
import { JamendoSource } from './jamendo';
import { SoundCloudSource } from './soundcloud';
import { YoutubeiSource } from './youtubei';
import { YtDlpYoutubeSource } from './youtube-ytdlp';

/**
 * Production source order. Measured in docs/youtube-spikes.md and docs/sources.md:
 *  - youtubei.js (~0.9s) first; SoundCloud and yt-dlp are hedged in if it is slow or fails.
 *  - SoundCloud only counts when title/artist match the query (its top hits are often edits/remixes).
 *  - Last resort (only when every full source failed), match-checked: Audius, Internet Archive (and Jamendo with a key).
 *  - Previews: Deezer (~0.2s), then iTunes.
 */
export function defaultResolver(): Resolver {
    const lastResort: Candidate[] = [
        { source: new AudiusSource(), hedgeMs: 0, minMatch: 0.75 },
        { source: new InternetArchiveSource(), hedgeMs: 0, minMatch: 0.75 },
    ];
    if (process.env.JAMENDO_CLIENT_ID) lastResort.unshift({ source: new JamendoSource(), hedgeMs: 0, minMatch: 0.75 });
    return new Resolver({
        full: [
            { source: new YoutubeiSource(), hedgeMs: 0 },
            { source: new SoundCloudSource(), hedgeMs: 1500, minMatch: 0.75 },
            { source: new YtDlpYoutubeSource(), hedgeMs: 3000 },
        ],
        lastResort,
        previews: [
            { source: new DeezerPreviewSource(), hedgeMs: 0, minMatch: 0.5 },
            { source: new ItunesPreviewSource(), hedgeMs: 0, minMatch: 0.5 },
        ],
    });
}
