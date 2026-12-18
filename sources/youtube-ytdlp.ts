import type { Source, SourceHit } from './types';
import { runYtDlp } from './ytdlp';

/** YouTube via the pinned yt-dlp. Slowest YouTube path (~3.5s) but the most robust: last resort among full-track sources. */
export class YtDlpYoutubeSource implements Source {
    readonly name = 'yt-dlp';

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
