import { Candidate, Resolver } from '../resolver';
import { AudiusSource } from './audius';
import { DeezerPreviewSource } from './deezer';
import { FunkwhaleSource } from './funkwhale';
import { InternetArchiveSource } from './internetarchive';
import { ItunesPreviewSource } from './itunes';
import { JamendoSource } from './jamendo';
import { OpenverseSource } from './openverse';
import { SoundCloudSource } from './soundcloud';
import { YoutubeiSource } from './youtubei';
import { YtDlpYoutubeSource } from './youtube-ytdlp';
import { log } from '../log';
import type { SearchResult } from './types';

const pickerYoutube = new YoutubeiSource();

/** Choices for the picker: youtubei first, yt-dlp if it fails. */
export async function searchYoutube(query: string): Promise<SearchResult[]> {
    try {
        return await pickerYoutube.searchMany(query);
    } catch (e) {
        log('search:fallback', { q: query, err: (e as Error).message.slice(0, 120) });
        return new YtDlpYoutubeSource().searchMany(query);
    }
}

/**
 * Production source order. Measured in docs/youtube-spikes.md and docs/sources.md:
 *  - youtubei.js (~0.9s) first; SoundCloud and yt-dlp are hedged in if it is slow or fails.
 *  - SoundCloud only counts when title/artist match the query (its top hits are often edits/remixes).
 *  - Last resort (only when every full source failed), match-checked: Audius, Internet Archive (and Jamendo with a key).
 *  - Preview: youtubei partial URL only (first ~1MB from byte 0). Deezer/iTunes chorus clips removed
 *    because they start mid-song and produce a wrong position when the full file swaps in.
 */
export function defaultResolver(): Resolver {
    const lastResort: Candidate[] = [
        { source: new AudiusSource(), hedgeMs: 0, minMatch: 0.75 },
        { source: new FunkwhaleSource(), hedgeMs: 0, minMatch: 0.60 },
        { source: new OpenverseSource(), hedgeMs: 0, minMatch: 0.65 },
        { source: new DeezerPreviewSource(), hedgeMs: 0, minMatch: 0.65 }, // 30s preview only
        { source: new ItunesPreviewSource(), hedgeMs: 0, minMatch: 0.65 }, // 30s preview only
        { source: new InternetArchiveSource(), hedgeMs: 0, minMatch: 0.75 },
    ];
    if (process.env.JAMENDO_CLIENT_ID) lastResort.unshift({ source: new JamendoSource(), hedgeMs: 0, minMatch: 0.75 });
    return new Resolver({
        full: [
            { source: new YoutubeiSource(), hedgeMs: 0 }, // partial=true always; if PO-token closes, cold plays stall until soundcloud hedge fires
            { source: new SoundCloudSource(), hedgeMs: 800, minMatch: 0.75 }, // reduced from 1500: races youtubei partial for first full stream
            { source: new YtDlpYoutubeSource(), hedgeMs: 3000 },
        ],
        lastResort,
    });
}
