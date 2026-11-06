import type { Source, SourceHit } from './types';

/**
 * Spike: YouTube via youtubei.js (InnerTube) instead of yt-dlp. youtubei.js is ESM-only and this repo is commonjs,
 * so it is loaded with a dynamic import (Node 22 / tsx handle that). It has no JS runtime by default, so n/sig
 * deciphering needs the evaluator injected below.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Yt = any;

export type YtClient = 'WEB' | 'MWEB' | 'ANDROID' | 'ANDROID_VR' | 'IOS' | 'TV' | 'TV_EMBEDDED' | 'WEB_EMBEDDED' | 'YTMUSIC' | 'WEB_CREATOR';

export class YoutubeiSource implements Source {
    readonly name = 'youtubei';
    private yt?: Promise<Yt>;

    constructor(private readonly client?: YtClient) {}

    private init(): Promise<Yt> {
        return this.yt ??= (async () => {
            const lib: Yt = await import('youtubei.js');
            // youtubei.js ships no evaluator; the player script's n/sig function is plain JS, run it with `new Function`.
            // ponytail: unsandboxed run of YouTube's own player.js; use a vm/isolated-vm if that matters.
            lib.Platform.shim.eval = (data: { output: string }) => new Function(data.output)();
            lib.Log.setLevel(lib.Log.Level.NONE);
            return lib.Innertube.create();
        })();
    }

    /** Search + resolve in one go. Throws on failure; `undefined` when nothing found. */
    async search(query: string): Promise<SourceHit | undefined> {
        const yt = await this.init();
        const res = await yt.search(query, { type: 'video' });
        const v = res.results?.find((r: Yt) => r.type === 'Video');
        if (!v) return undefined;
        const info = await yt.getBasicInfo(v.video_id ?? v.id, this.client ? { client: this.client } : undefined);
        const audio = (info.streaming_data?.adaptive_formats ?? []).filter((f: Yt) => f.has_audio && !f.has_video);
        // prefer itag 140 (m4a 128k), else best bitrate
        const fmt = audio.find((f: Yt) => f.itag === 140) ?? audio.sort((a: Yt, b: Yt) => b.bitrate - a.bitrate)[0];
        const id: string = v.video_id ?? v.id;
        return {
            source: this.name,
            id,
            title: v.title?.text ?? info.basic_info.title ?? id,
            artist: v.author?.name ?? info.basic_info.author,
            durationSec: info.basic_info.duration ?? v.duration?.seconds,
            streamUrl: fmt ? await fmt.decipher(yt.session.player) : undefined,
            webUrl: `https://www.youtube.com/watch?v=${id}`
        };
    }
}
