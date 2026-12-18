import { Source, SourceHit } from './types';
import { getJson } from './http';

/** iTunes Search API: keyless, 30s AAC preview (m4a). PREVIEW ONLY, durationSec = 30. */
export class ItunesPreviewSource implements Source {
    readonly name = 'itunes-preview';
    async search(query: string): Promise<SourceHit | undefined> {
        const r = await getJson<{ results: any[] }>(`https://itunes.apple.com/search?media=music&entity=song&limit=1&term=${encodeURIComponent(query)}`, this.name);
        const t = r.results?.[0];
        if (!t?.previewUrl) return undefined;
        return { source: this.name, id: String(t.trackId), title: t.trackName, artist: t.artistName, durationSec: 30, streamUrl: t.previewUrl, webUrl: t.trackViewUrl };
    }
}
