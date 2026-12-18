import { Source, SourceHit } from './types';
import { getJson, overlap } from './http';

/** Internet Archive: advancedsearch + metadata + download URL. Mostly live recordings/netlabels/78s; weak for mainstream studio tracks. */
export class InternetArchiveSource implements Source {
    readonly name = 'internetarchive';
    async search(query: string): Promise<SourceHit | undefined> {
        const q = `(${query.replace(/["():]/g, ' ')}) AND mediatype:audio`;
        const s = await getJson<{ response: { docs: any[] } }>(`https://archive.org/advancedsearch.php?q=${encodeURIComponent(q)}&fl%5B%5D=identifier&fl%5B%5D=title&fl%5B%5D=creator&rows=3&sort%5B%5D=downloads+desc&output=json`, this.name);
        const doc = s.response?.docs?.[0];
        if (!doc) return undefined;
        const m = await getJson<{ files?: any[] }>(`https://archive.org/metadata/${encodeURIComponent(doc.identifier)}`, this.name);
        const mp3s = (m.files ?? []).filter(f => /\.mp3$/i.test(f.name));
        const f = mp3s.sort((a, b) => overlap(query, b.title ?? b.name) - overlap(query, a.title ?? a.name))[0];
        if (!f) return undefined;
        const creator = Array.isArray(doc.creator) ? doc.creator[0] : doc.creator;
        return { source: this.name, id: `${doc.identifier}/${f.name}`, title: f.title ?? doc.title, artist: creator, durationSec: f.length ? (String(f.length).includes(':') ? String(f.length).split(':').reduce((a, p) => a * 60 + Number(p), 0) : Math.round(Number(f.length))) || undefined : undefined,
            streamUrl: `https://archive.org/download/${encodeURIComponent(doc.identifier)}/${f.name.split('/').map(encodeURIComponent).join('/')}`, webUrl: `https://archive.org/details/${doc.identifier}` };
    }
}
