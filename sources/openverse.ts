import { Source, SourceHit } from './types';
import { getJson, overlap } from './http';

/** Openverse audio API (keyless, anonymous rate limit): CC-licensed audio aggregated from Jamendo, FMA, Freesound, Wikimedia. Weak for mainstream songs. */
export class OpenverseSource implements Source {
    readonly name = 'openverse';
    async search(query: string): Promise<SourceHit | undefined> {
        const r = await getJson<{ results?: any[] }>(`https://api.openverse.org/v1/audio/?q=${encodeURIComponent(query)}&page_size=5`, this.name);
        const t = (r.results ?? []).filter(x => x.url)
            .sort((a, b) => overlap(query, `${b.creator} ${b.title}`) - overlap(query, `${a.creator} ${a.title}`))[0];
        if (!t) return undefined;
        return { source: this.name, id: t.id, title: t.title, artist: t.creator, durationSec: t.duration ? Math.round(t.duration / 1000) : undefined, streamUrl: t.url, webUrl: t.foreign_landing_url };
    }
}
