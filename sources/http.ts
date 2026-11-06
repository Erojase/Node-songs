/** Shared helpers for the music sources. */
export const UA = 'Soundbound/1.0 (terminal music player)';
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

export function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
    let t: NodeJS.Timeout;
    const timeout = new Promise<never>((_, rej) => { t = setTimeout(() => rej(new Error(`${label}: timeout after ${ms}ms`)), ms); t.unref(); });
    return Promise.race([p, timeout]).finally(() => clearTimeout(t));
}

/** Is this URL fetchable with a plain bounded Range GET? (~50ms; fresh googlevideo URLs are dead about half the time.) */
export async function probeUrl(url: string, headers?: Record<string, string>): Promise<boolean> {
    try {
        const res = await fetch(url, { headers: { 'User-Agent': UA, ...headers, Range: 'bytes=0-1' }, signal: AbortSignal.timeout(4000) });
        res.body?.cancel().catch(() => { /* already closed */ });
        return res.status === 200 || res.status === 206;
    } catch {
        return false;
    }
}
