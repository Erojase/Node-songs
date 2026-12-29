import { cleanTitle } from '../links';
import type { SearchResult, Source, SourceHit } from './types';
import { runYtDlp } from './ytdlp';

// shortcut: longer playlists are cut here, page through them if anyone needs more
export const PLAYLIST_MAX = 500;

/** Parse the flat-playlist JSON lines emitted by yt-dlp. */
export function parseYoutubePlaylistOutput(out: string): { name: string; link: string }[] {
    return out.split('\n').flatMap(line => {
        let entry: { id?: unknown; title?: unknown };
        try { entry = JSON.parse(line) ?? {}; } catch { return []; }
        const { id, title } = entry;
        if (typeof id !== 'string' || !/^[\w-]{11}$/.test(id) || typeof title !== 'string') return [];
        const name = cleanTitle(title);
        if (!name || /^\[(deleted|private) video\]$/i.test(name)) return [];
        return [{ name, link: `https://www.youtube.com/watch?v=${id}` }];
    });
}

/** The videos of a playlist URL (from parseLink), without extracting any of them. */
export async function youtubePlaylist(url: string, max = PLAYLIST_MAX): Promise<{ name: string; link: string }[]> {
    const out = await runYtDlp([
        url, '--flat-playlist', '--no-warnings', '--no-cache-dir', '--playlist-end', String(max),
        '-O', '%(.{id,title})j'
    ], 60000);
    return parseYoutubePlaylistOutput(out);
}

/** YouTube's "Mix" for a video (the seed comes first): one request. Empty, with no request, for other sources. */
export async function youtubeRelated({ id, source }: { id: string; source?: string }) {
    if ((source && source !== 'youtube') || !/^[\w-]{11}$/.test(id)) return [];
    return youtubePlaylist(`https://www.youtube.com/watch?v=${id}&list=RD${id}`, 25);
}

/** YouTube via the pinned yt-dlp. Slowest YouTube path (~3.5s) but the most robust: last resort among full-track sources. */
export class YtDlpYoutubeSource implements Source {
    readonly name = 'yt-dlp';

    /** Up to `limit` videos for a query, without extracting any of them. */
    async searchMany(query: string, limit = 15): Promise<SearchResult[]> {
        const out = await runYtDlp([
            `ytsearch${limit}:${query}`, '--flat-playlist', '--no-warnings', '--no-cache-dir',
            '-O', '%(id)s\t%(title)s\t%(channel,uploader)s\t%(duration)s'
        ]);
        return out.split('\n').filter(l => l.includes('\t')).map(l => {
            const [id, title, artist, dur] = l.trim().split('\t');
            return { id, title, artist: artist && artist !== 'NA' ? artist : undefined, durationSec: Number(dur) || undefined };
        });
    }

    /** `query` is a search or a watch URL. */
    async search(query: string): Promise<SourceHit | undefined> {
        const args = [
            /^https?:\/\//i.test(query) ? query : `ytsearch1:${query}`,
            '--no-playlist', '--no-warnings', '--no-check-formats', '--no-cache-dir',
            '-f', 'bestaudio[ext=m4a]/bestaudio',
            '-O', '%(id)s', '-O', '%(title)s', '-O', '%(artist,uploader)s', '-O', '%(duration)s', '-O', 'urls'
        ];
        // web_embedded: its googlevideo URLs work for plain HTTP clients (about half are still dead, the resolver probes).
        // The default TV client's URLs 403 outside yt-dlp, so for videos that block embedding there is no stream URL
        // and the caller downloads with yt-dlp instead.
        let out: string;
        let usable = true;
        try {
            out = await runYtDlp([...args, '--extractor-args', 'youtube:player_client=web_embedded']);
        } catch {
            out = await runYtDlp(args);
            usable = false;
        }
        const [id, title, artist, dur, streamUrl] = out.split('\n').map(l => l.trim());
        if (!id || !title) return undefined;
        const d = Number(dur);
        return {
            source: 'youtube', id, title, artist: artist && artist !== 'NA' ? artist : undefined,
            durationSec: dur && Number.isFinite(d) ? d : undefined,
            webUrl: `https://www.youtube.com/watch?v=${id}`,
            streamUrl: usable && streamUrl?.startsWith('http') ? streamUrl : undefined
        };
    }
}
