import { Source, SourceHit } from './types';
import { getJson, overlap } from './http';

const APP = 'Soundbound';
let hosts: string[] | undefined;
let hostsAt = 0;
const HOSTS_TTL_MS = 60 * 60 * 1000; // 1 hour

/** Audius: public API, discovery host list from api.audius.co, stream via /v1/tracks/{id}/stream (302 -> content node). */
export class AudiusSource implements Source {
    readonly name = 'audius';
    async search(query: string): Promise<SourceHit | undefined> {
        if (!hosts || Date.now() - hostsAt > HOSTS_TTL_MS) {
            hosts = (await getJson<{ data: string[] }>('https://api.audius.co', this.name)).data;
            hostsAt = Date.now();
        }
        if (!hosts?.length) throw new Error('audius: no discovery hosts');
        const host = hosts[Math.floor(Math.random() * hosts.length)];
        const r = await getJson<{ data: any[] }>(`${host}/v1/tracks/search?query=${encodeURIComponent(query)}&limit=8&app_name=${APP}`, this.name);
        const t = (r.data ?? []).filter(x => x.is_streamable !== false)
            .sort((a, b) => overlap(query, `${b.user?.name} ${b.title}`) - overlap(query, `${a.user?.name} ${a.title}`))[0];
        if (!t) return undefined;
        return { source: this.name, id: t.id, title: t.title, artist: t.user?.name, durationSec: t.duration,
            streamUrl: `${host}/v1/tracks/${t.id}/stream?app_name=${APP}`, webUrl: t.permalink ? `https://audius.co${t.permalink}` : undefined };
    }
}
