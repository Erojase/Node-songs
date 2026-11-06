/** Shared helpers for the non-YouTube spike sources. */
export const UA = 'Node-songs-spike/0.1 (terminal music player research)';
export const TIMEOUT_MS = 8000;

export async function getJson<T = any>(url: string, name: string): Promise<T> {
    let res: Response;
    try {
        res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (e) {
        throw new Error(`${name}: request failed (${(e as Error).name === 'TimeoutError' ? 'timeout' : (e as Error).message})`);
    }
    if (!res.ok) throw new Error(`${name}: HTTP ${res.status} for ${new URL(url).host}`);
    try { return (await res.json()) as T; } catch { throw new Error(`${name}: invalid JSON`); }
}

const words = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').match(/[a-z0-9]+/g) ?? [];

/** Fraction of query words found in "artist title" (0..1). Used to pick among candidates and to judge results. */
export function overlap(query: string, text: string): number {
    const q = words(query), t = new Set(words(text));
    return q.length ? q.filter(w => t.has(w)).length / q.length : 0;
}
