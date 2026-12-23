import { log } from './log';
import { overlap, probeUrl, withTimeout } from './sources/http';
import type { Source, SourceHit } from './sources/types';

export interface Candidate {
    source: Source;
    /** Start this source this many ms after the first one if nothing has answered yet (hedged request). A failure
     *  of every earlier source starts it immediately. */
    hedgeMs: number;
    /** Minimum title/artist word overlap with the query (0..1) for a hit to count. Unset = trust the source's ranking. */
    minMatch?: number;
}

export interface ResolverOptions {
    /** Raced for the full track. */
    full: Candidate[];
    /** Tried in order, only when every `full` source failed or found nothing. */
    lastResort?: Candidate[];
    /** Tried in order for a short clip that starts playing while the full track loads. */
    previews?: Candidate[];
    probe?: (hit: SourceHit) => Promise<boolean>;
    attemptTimeoutMs?: number;
    /** A source that fails `failures` times in a row is skipped for `coolOffMs`. */
    breaker?: { failures: number; coolOffMs: number };
    now?: () => number;
}

const HLS = /\.m3u8(\?|$)/i;

/** Finds the fastest playable source for a query: hedged race, probed URLs, per-source health. */
export class Resolver {
    private readonly health = new Map<string, { fails: number; openUntil: number }>();
    private readonly probe: (hit: SourceHit) => Promise<boolean>;
    private readonly now: () => number;
    private readonly timeoutMs: number;
    private readonly breaker: { failures: number; coolOffMs: number };

    constructor(private readonly opts: ResolverOptions) {
        this.probe = opts.probe ?? ((h) => probeUrl(h.streamUrl!, h.streamHeaders));
        this.now = opts.now ?? Date.now;
        this.timeoutMs = opts.attemptTimeoutMs ?? 12000;
        this.breaker = opts.breaker ?? { failures: 3, coolOffMs: 60_000 };
    }

    /** Best playable hit for `query`. Rejects when no source could provide one. */
    async resolve(query: string): Promise<SourceHit> {
        const errors: string[] = [];
        const hit = await this.race(this.open(this.opts.full), query, errors);
        if (hit) return hit;
        if (this.opts.lastResort?.length) log('resolver:lastresort', { q: query });
        for (const c of this.open(this.opts.lastResort ?? [])) {
            try {
                const h = await this.attempt(c, query);
                if (h) return h;
            } catch (e) { errors.push((e as Error).message); }
        }
        throw new Error(`No source could play "${query}"${errors.length ? ` (${errors.join('; ')})` : ''}`);
    }

    /** Like resolve() but skips partial hits; partial sources trigger the next hedged source immediately.
     *  Falls through to lastResort sources when all full sources are partial or fail. */
    async resolveNonPartial(query: string): Promise<SourceHit | undefined> {
        const errors: string[] = [];
        const hit = await this.race(this.open(this.opts.full), query, errors, h => !h.partial);
        if (hit) return hit;
        if (this.opts.lastResort?.length) log('resolver:lastresort', { q: query });
        for (const c of this.open(this.opts.lastResort ?? [])) {
            try {
                const h = await this.attempt(c, query);
                if (h && !h.partial) return h;
            } catch (e) { errors.push((e as Error).message); }
        }
        return undefined;
    }

    /** A short clip to start playing right away, or undefined. Never throws. */
    async preview(query: string): Promise<SourceHit | undefined> {
        for (const c of this.opts.previews ?? []) {
            try {
                const h = await this.attempt(c, query);
                if (h?.streamUrl) return h;
            } catch { /* next preview source */ }
        }
        return undefined;
    }

    /** Sources currently skipped by the circuit breaker (for diagnostics). */
    public tripped(): string[] {
        return [...this.health].filter(([, h]) => h.openUntil > this.now()).map(([n]) => n);
    }

    // Sources whose breaker is open are skipped; if that would leave none, try them all anyway.
    private open(list: Candidate[]): Candidate[] {
        const ok = list.filter((c) => (this.health.get(c.source.name)?.openUntil ?? 0) <= this.now());
        return ok.length ? ok : list;
    }

    private race(order: Candidate[], query: string, errors: string[], accept: (h: SourceHit) => boolean = () => true): Promise<SourceHit | undefined> {
        if (!order.length) return Promise.resolve(undefined);
        return new Promise((resolve) => {
            const started = new Set<number>();
            const timers: NodeJS.Timeout[] = [];
            let finished = false;
            let failed = 0;
            const finish = (h?: SourceHit) => {
                if (finished) return;
                finished = true;
                timers.forEach(clearTimeout);
                resolve(h);
            };
            const fail = () => {
                if (++failed === order.length) return finish(undefined);
                const next = order.findIndex((_, j) => !started.has(j)); // don't wait out the hedge delay of a failed race
                if (next >= 0) start(next);
            };
            const start = (i: number) => {
                if (finished || started.has(i)) return;
                started.add(i);
                this.attempt(order[i], query).then(
                    (h) => (h && accept(h) ? finish(h) : fail()),
                    (e) => { errors.push((e as Error).message); fail(); });
            };
            order.forEach((c, i) => {
                if (i === 0 || c.hedgeMs <= 0) return start(i);
                const t = setTimeout(() => start(i), c.hedgeMs);
                t.unref();
                timers.push(t);
            });
        });
    }

    /** One source, one query: a playable hit, `undefined` (no usable match) or a thrown error (source failed). */
    private async attempt(c: Candidate, query: string): Promise<SourceHit | undefined> {
        const name = c.source.name;
        const t0 = Date.now();
        try {
            let raw = await withTimeout(c.source.search(query), this.timeoutMs, name);
            // a watch URL names one video: a text-search source would answer with some other song
            if (/^https?:\/\/(www\.)?youtube\.com\/watch/.test(query) && raw?.source !== 'youtube') raw = undefined;
            const matchFail = raw !== undefined && c.minMatch !== undefined && overlap(query, `${raw.artist ?? ''} ${raw.title}`) < c.minMatch;
            if (matchFail) raw = undefined;
            const hit = raw ? await this.usable(raw, name) : undefined;
            this.record(name, true);
            const ms = Date.now() - t0;
            if (hit) log('source:hit', { q: query, source: name, title: hit.title, partial: hit.partial ?? false, ms });
            else log('source:miss', { q: query, source: name, reason: matchFail ? 'minmatch' : 'no_result', ms });
            return hit;
        } catch (e) {
            this.record(name, false);
            log('source:fail', { q: query, source: name, err: (e as Error).message.slice(0, 120), ms: Date.now() - t0 });
            throw e;
        }
    }

    // Keep a stream URL only if plain Range requests work; otherwise fall back to a page URL for yt-dlp to download.
    private async usable(hit: SourceHit, name: string): Promise<SourceHit | undefined> {
        let streamUrl = hit.streamUrl && !HLS.test(hit.streamUrl) ? hit.streamUrl : undefined;
        if (streamUrl && !(await this.probe({ ...hit, streamUrl }))) streamUrl = undefined;
        if (!streamUrl && !hit.webUrl) throw new Error(`${name}: stream URL is dead`);
        return { ...hit, streamUrl, streamHeaders: streamUrl ? hit.streamHeaders : undefined };
    }

    private record(name: string, ok: boolean) {
        const h = this.health.get(name) ?? { fails: 0, openUntil: 0 };
        h.fails = ok ? 0 : h.fails + 1;
        h.openUntil = h.fails >= this.breaker.failures ? this.now() + this.breaker.coolOffMs : 0;
        this.health.set(name, h);
    }
}
