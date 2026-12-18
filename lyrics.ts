import { log } from './log';
import type { Track } from './fetcher';

export interface LyricLine {
    timeMs: number;
    text: string;
}

export interface LyricsRecord {
    id: number;
    trackName: string;
    artistName: string;
    albumName?: string | null;
    duration?: number | null;
    instrumental?: boolean;
    plainLyrics?: string | null;
    syncedLyrics?: string | null;
}

export interface LyricsCandidate {
    record: LyricsRecord;
    score: number;
}

export function trackKey(track: Track | undefined): string {
    return track ? [track.id, track.title, track.artist ?? '', track.durationSec ?? ''].join('|') : '';
}

/** Parse line-timed LRC, including multiple timestamps and the common global offset tag. */
export function parseLrc(source: string): LyricLine[] {
    let offsetMs = 0;
    const lines: LyricLine[] = [];
    const stamp = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
    for (const raw of source.replace(/^\uFEFF/, '').split(/\r?\n/)) {
        const offset = /^\[offset\s*:\s*(-?\d+)\s*\]$/i.exec(raw.trim());
        if (offset) { offsetMs = Number(offset[1]); continue; }
        stamp.lastIndex = 0;
        const times: number[] = [];
        let match: RegExpExecArray | null;
        while ((match = stamp.exec(raw))) {
            const fraction = match[3] ? Number(`0.${match[3]}`) * 1000 : 0;
            times.push(Number(match[1]) * 60_000 + Number(match[2]) * 1000 + fraction + offsetMs);
        }
        if (!times.length) continue;
        const text = raw.replace(stamp, '').trim();
        if (!text || /^\[[a-z]+\s*:/i.test(text)) continue;
        for (const timeMs of times) lines.push({ timeMs: Math.max(0, timeMs), text });
    }
    return lines.sort((a, b) => a.timeMs - b.timeMs);
}

/** Index of the line active at `positionMs`; -1 means the first timestamp has not arrived yet. */
export function activeLyricIndex(lines: readonly LyricLine[], positionMs: number): number {
    let low = 0, high = lines.length - 1, found = -1;
    while (low <= high) {
        const mid = (low + high) >>> 1;
        if (lines[mid].timeMs <= positionMs) { found = mid; low = mid + 1; }
        else high = mid - 1;
    }
    return found;
}

const words = (value: string) => value.toLocaleLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .match(/[a-z0-9]+/g) ?? [];

function overlap(a: string, b: string): number {
    const left = words(a);
    if (!left.length) return 0;
    const right = new Set(words(b));
    return left.filter(word => right.has(word)).length / left.length;
}

function titleSimilarity(a: string, b: string): number {
    const left = new Set(words(a));
    const right = new Set(words(b));
    if (!left.size || !right.size) return 0;
    const common = [...left].filter(word => right.has(word)).length;
    return common / new Set([...left, ...right]).size;
}

export function scoreLyricsMatch(track: Track, record: LyricsRecord): number {
    const titleA = words(track.title).join(' ');
    const titleB = words(record.trackName).join(' ');
    const title = titleA === titleB ? 1 : Math.max(
        titleSimilarity(track.title, record.trackName),
        titleSimilarity(track.query ?? '', record.trackName),
    );
    const artist = track.artist ? overlap(track.artist, record.artistName) : 0.5;
    const duration = track.durationSec && record.duration
        ? Math.max(0, 1 - Math.abs(track.durationSec - record.duration) / 20)
        : 0.5;
    return title * 0.55 + artist * 0.25 + duration * 0.2;
}

export function rankLyrics(track: Track, records: readonly LyricsRecord[]): LyricsCandidate[] {
    return records
        .filter(record => !!record.syncedLyrics || !!record.plainLyrics || record.instrumental)
        .map(record => ({ record, score: scoreLyricsMatch(track, record) }))
        .filter(candidate => candidate.score >= 0.48)
        .sort((a, b) => b.score - a.score || Number(!!b.record.syncedLyrics) - Number(!!a.record.syncedLyrics));
}

const DEFAULT_BASE = 'https://lrclib.net';
const USER_AGENT = 'Soundbound/1.0 (https://github.com/Erojase/Node-songs)';

export class LyricsClient {
    private readonly baseUrl: string;
    private readonly fetcher: typeof fetch;
    private readonly cache = new Map<string, LyricsCandidate[]>();

    constructor(options: { baseUrl?: string; fetcher?: typeof fetch } = {}) {
        this.baseUrl = (options.baseUrl ?? DEFAULT_BASE).replace(/\/$/, '');
        this.fetcher = options.fetcher ?? fetch;
    }

    async lookup(track: Track, signal?: AbortSignal, force = false): Promise<LyricsCandidate[]> {
        const key = trackKey(track);
        const cached = this.cache.get(key);
        if (cached && !force) return cached;
        if (track.artist) {
            const params = new URLSearchParams({ track_name: track.title, artist_name: track.artist });
            if (track.durationSec && track.durationSec > 0 && track.durationSec <= 3600) params.set('duration', String(track.durationSec));
            const exact = await this.request<LyricsRecord | null>(`/api/get?${params}`, signal, true);
            if (exact) {
                const candidate = rankLyrics(track, [exact])[0];
                if (candidate && candidate.score >= 0.72) {
                    this.cache.set(key, [candidate]);
                    return [candidate];
                }
            }
        }

        // Search by title+artist; if 0 raw hits and artist was included, retry title-only (uploader ≠ artist).
        const searchFor = async (title: string, t: Track): Promise<LyricsCandidate[]> => {
            const q = [t.artist, title].filter(Boolean).join(' ');
            log('lyrics:search', { q });
            let raw = await this.request<LyricsRecord[]>(`/api/search?${new URLSearchParams({ q })}`, signal);
            if (t.artist && (!Array.isArray(raw) || !raw.length)) {
                log('lyrics:search:no_artist_retry', { q: title });
                raw = await this.request<LyricsRecord[]>(`/api/search?${new URLSearchParams({ q: title })}`, signal);
            }
            const ranked = rankLyrics(t, Array.isArray(raw) ? raw : []);
            log('lyrics:search:result', { title, ranked: ranked.length, top: ranked[0]?.score, trackName: ranked[0]?.record.trackName });
            return ranked;
        };

        if (!track.title) return [];
        let result = await searchFor(track.title, track);

        const needsBetter = () => !result.length || result[0].score < 0.72;
        const keepBetter = (candidate: LyricsCandidate[]) => {
            if (candidate.length && (!result.length || candidate[0].score > result[0].score)) result = candidate;
        };

        // Fallback 1: strip trailing parentheticals like "(with Lyrics)", "(Official Video)" and retry.
        if (needsBetter()) {
            const cleanTitle = track.title.replace(/\s*[\(\[][^\)\]]+[\)\]]\s*$/g, '').trim();
            if (cleanTitle && cleanTitle !== track.title) {
                log('lyrics:fallback1', { cleanTitle });
                keepBetter(await searchFor(cleanTitle, { ...track, title: cleanTitle }));
            }
        }

        // Fallback 2: extract leaf title after last " - " ("Game - Song Title" YouTube format).
        if (needsBetter()) {
            const base = track.title.replace(/\s*[\(\[][^\)\]]+[\)\]]\s*$/g, '').trim();
            const dashIdx = base.lastIndexOf(' - ');
            if (dashIdx >= 0) {
                const leafTitle = base.slice(dashIdx + 3).trim();
                if (leafTitle && leafTitle !== base) {
                    log('lyrics:fallback2', { leafTitle });
                    keepBetter(await searchFor(leafTitle, { ...track, title: leafTitle }));
                }
            }
        }

        log('lyrics:final', { title: track.title, result: result.length, top: result[0]?.score, trackName: result[0]?.record.trackName });
        if (result.length) this.cache.set(key, result); // don't cache misses so the next attempt retries
        return result;
    }

    private async request<T>(route: string, signal?: AbortSignal, notFoundIsEmpty = false): Promise<T | undefined> {
        const response = await this.fetcher(`${this.baseUrl}${route}`, {
            headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
            signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000),
        });
        if (notFoundIsEmpty && response.status === 404) return undefined;
        if (response.status === 429) {
            const wait = response.headers.get('retry-after');
            throw new Error(`Lyrics provider rate limit${wait ? `; retry after ${wait}s` : ''}`);
        }
        if (!response.ok) throw new Error(`Lyrics provider HTTP ${response.status}`);
        return await response.json() as T;
    }
}
