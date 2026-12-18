import { Source, SourceHit } from './types';
import { getJson } from './http';

/** Jamendo (CC-licensed music). Needs a free client_id from devportal.jamendo.com, read from JAMENDO_CLIENT_ID. UNTESTED here (no key). */
export class JamendoSource implements Source {
    readonly name = 'jamendo';
    async search(query: string): Promise<SourceHit | undefined> {
        const id = process.env.JAMENDO_CLIENT_ID;
        if (!id) throw new Error('jamendo: JAMENDO_CLIENT_ID not set');
        const r = await getJson<{ headers?: { status: string; error_message?: string }; results?: any[] }>(
            `https://api.jamendo.com/v3.0/tracks/?client_id=${encodeURIComponent(id)}&format=json&limit=1&audioformat=mp32&search=${encodeURIComponent(query)}`, this.name);
        if (r.headers?.status === 'failed') throw new Error(`jamendo: ${r.headers.error_message}`);
        const t = r.results?.[0];
        if (!t?.audio) return undefined;
        return { source: this.name, id: t.id, title: t.name, artist: t.artist_name, durationSec: t.duration, streamUrl: t.audio, webUrl: t.shareurl };
    }
}
