import vm from 'node:vm';
import { probeUrl, withTimeout } from './http';
import type { SearchResult, Source, SourceHit } from './types';

/**
 * YouTube via youtubei.js (InnerTube): ~0.9s from query to a usable URL, against ~3.5s for yt-dlp (docs/youtube-spikes.md).
 * youtubei.js is ESM-only and this repo is commonjs, so it is loaded with a dynamic import.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Yt = any;

export type YtClient = 'WEB' | 'MWEB' | 'ANDROID' | 'ANDROID_VR' | 'IOS' | 'TV' | 'TV_EMBEDDED' | 'WEB_EMBEDDED' | 'YTMUSIC' | 'WEB_CREATOR';

// ANDROID_VR first: exempt from PO tokens (WEB/ANDROID return no URL without one). IOS, YTMUSIC are fallbacks.
// ponytail: the PO-token exemption can be closed by YouTube any day; the resolver then falls through to yt-dlp.
export const DEFAULT_CLIENTS: YtClient[] = ['ANDROID_VR', 'IOS', 'YTMUSIC'];

export class YoutubeiSource implements Source {
    readonly name = 'youtubei';
    private yt?: Promise<Yt>;

    constructor(private readonly clients: YtClient[] = DEFAULT_CLIENTS) { }

    private init(): Promise<Yt> {
        const p = this.yt ??= (async () => {
            const lib: Yt = await import('youtubei.js');
            // youtubei.js ships no evaluator: it hands us YouTube's n/sig function as JS. Run it in a fresh vm context
            // (no require/process/fs) with a time limit. ponytail: vm is not a hard security boundary.
            lib.Platform.shim.eval = (data: { output: string }) =>
                vm.runInNewContext(`(function(){${data.output}})()`, Object.create(null), { timeout: 2000 });
            lib.Log.setLevel(lib.Log.Level.NONE);
            return lib.Innertube.create();
        })();
        p.catch(() => { if (this.yt === p) this.yt = undefined; }); // a failed init (network) can be retried
        return p;
    }

    /** Up to `limit` videos for a query. One search request, no stream extraction. */
    async searchMany(query: string, limit = 15): Promise<SearchResult[]> {
        const yt = await withTimeout(this.init(), 8000, this.name);
        const res = await withTimeout<Yt>(yt.search(query, { type: 'video' }), 8000, this.name);
        return (res.results ?? []).filter((r: Yt) => r.type === 'Video').slice(0, limit).map((v: Yt): SearchResult => ({
            id: v.video_id ?? v.id,
            title: v.title?.text ?? v.video_id ?? v.id,
            artist: v.author?.name,
            durationSec: v.duration?.seconds
        }));
    }

    /** `query` is a search or a watch URL. */
    async search(query: string): Promise<SourceHit | undefined> {
        const yt = await withTimeout(this.init(), 8000, this.name);
        const picked = /^https?:\/\/(?:www\.)?youtube\.com\/watch\?v=([\w-]+)/.exec(query)?.[1];
        const v: Partial<SearchResult> | undefined = picked ? { id: picked } : (await this.searchMany(query, 1))[0];
        if (!v?.id) return undefined;
        const id = v.id;
        let last = 'no audio format';
        for (const client of this.clients) {
            try {
                const info = await withTimeout<Yt>(yt.getBasicInfo(id, { client }), 8000, this.name);
                const audio = (info.streaming_data?.adaptive_formats ?? []).filter((f: Yt) => f.has_audio && !f.has_video);
                // prefer itag 140 (m4a 128k), else best bitrate
                const fmt = audio.find((f: Yt) => f.itag === 140) ?? audio.sort((a: Yt, b: Yt) => b.bitrate - a.bitrate)[0];
                if (!fmt) continue;
                const streamUrl: string = await fmt.decipher(yt.session.player);
                if (!streamUrl || !(await probeUrl(streamUrl))) { last = `${client} url not playable`; continue; }
                return {
                    source: 'youtube', id,
                    title: v.title ?? info.basic_info.title ?? id,
                    artist: v.artist ?? info.basic_info.author,
                    durationSec: info.basic_info.duration ?? v.durationSec,
                    streamUrl,
                    partial: true, // measured for ANDROID_VR, IOS and YTMUSIC: ranges past ~1MB / offset 0 answer 403
                    webUrl: `https://www.youtube.com/watch?v=${id}`
                };
            } catch (e) {
                last = `${client}: ${(e as Error).message}`;
            }
        }
        throw new Error(`youtubei: no playable stream for ${id} (${last})`);
    }
}
