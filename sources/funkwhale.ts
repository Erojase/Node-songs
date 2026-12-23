import { Source, SourceHit } from './types';
import { getJson, overlap } from './http';

/** Funkwhale (open.audio): public REST v2, no auth. CC-licensed federated music catalog. Full streams via listen_url. */
export class FunkwhaleSource implements Source {
    readonly name = 'funkwhale';
    async search(query: string): Promise<SourceHit | undefined> {
        const r = await getJson<{ results?: any[] }>(`https://open.audio/api/v2/tracks/?q=${encodeURIComponent(query)}&page_size=5`, this.name);
        const t = (r.results ?? []).filter(x => x.listen_url)
            .sort((a, b) => overlap(query, `${b.artist?.name} ${b.title}`) - overlap(query, `${a.artist?.name} ${a.title}`))[0];
        if (!t) return undefined;
        return { source: this.name, id: String(t.id), title: t.title, artist: t.artist?.name,
            durationSec: t.duration ? Math.round(t.duration) : undefined,
            streamUrl: t.listen_url, webUrl: t.url ? `https://open.audio${t.url}` : undefined };
    }
}
