import { Source, SourceHit } from './types';
import { getJson } from './http';

/** Deezer public search API: keyless, 30s MP3 preview. PREVIEW ONLY, durationSec = 30 (real track length is `duration`). */
export class DeezerPreviewSource implements Source {
    readonly name = 'deezer-preview';
    async search(query: string): Promise<SourceHit | undefined> {
        const r = await getJson<{ data?: any[]; error?: any }>(`https://api.deezer.com/search?limit=1&q=${encodeURIComponent(query)}`, this.name);
        if (r.error) throw new Error(`deezer-preview: API error ${JSON.stringify(r.error)}`);
        const t = r.data?.[0];
        if (!t?.preview) return undefined;
        return { source: this.name, id: String(t.id), title: t.title, artist: t.artist?.name, durationSec: 30, streamUrl: t.preview, webUrl: t.link };
    }
}
