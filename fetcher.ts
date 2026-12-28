import fs from 'fs';
import path from 'path';
import { appDir, dataDir } from './paths';
import { Resolver } from './resolver';
import { defaultResolver } from './sources';
import { UA } from './sources/http';
import type { SourceHit } from './sources/types';
import { runYtDlp } from './sources/ytdlp';
import { PassThrough } from 'stream';
import { log } from './log';
import { Settings } from './settings';

export interface Track {
    id: string;                              // cache key and file name: bare id for YouTube, `<source>-<id>` otherwise
    title: string;
    artist?: string;
    durationSec?: number;
    webUrl?: string;                         // page URL a yt-dlp download can use
    streamUrl?: string;                      // plain-HTTP fetchable audio (probed by the resolver)
    streamHeaders?: Record<string, string>;
    partial?: boolean;                       // streamUrl serves only the first ~1MB: preview material, not a download source
    source?: string;
    query?: string;                          // what the user asked for, to re-resolve when the stream URL dies
}

export interface ProgressiveFile {
    input: PassThrough;
    complete: Promise<string>;
    cancel(): void;
}

const STREAM_TTL_MS = 60 * 60 * 1000; // googlevideo urls live ~6h; trust them for 1h
const CHUNK = 1_000_000;              // youtubei (ANDROID_VR) URLs answer 403 to ranges above ~1 MiB (measured); smaller is always fine
const PARALLEL = 3;                   // chunks in flight per file
const resourcesDir = path.join(appDir, 'resources');

export const normalizeQuery = (q: string): string => q.trim().toLowerCase().replace(/\s+/g, ' ');

// Cleanup only: Windows refuses to delete a file another process has open, which must not fail a good download.
const remove = (p: string) => { try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* retried or evicted later */ } };

const safeId = (s: string) => s.replace(/[^\w.-]/g, '_');

function toTrack(hit: SourceHit, query: string): Track {
    return {
        id: hit.source === 'youtube' ? hit.id : `${safeId(hit.source)}-${safeId(hit.id)}`,
        title: hit.title, artist: hit.artist, durationSec: hit.durationSec,
        webUrl: hit.webUrl, streamUrl: hit.streamUrl, streamHeaders: hit.streamHeaders, partial: hit.partial,
        source: hit.source, query
    };
}

function extFor(contentType: string | null, url: string): string {
    const ct = contentType ?? new URL(url).searchParams.get('mime') ?? '';
    if (ct.includes('mpeg')) return 'mp3';
    if (ct.includes('mp4') || ct.includes('aac')) return 'm4a';
    if (ct.includes('webm')) return 'webm';
    if (ct.includes('ogg')) return 'ogg';
    return /\.(mp3|m4a|ogg|opus|webm|wav|flac)(\?|$)/i.exec(url)?.[1].toLowerCase() ?? 'audio';
}

type CacheEntry = { track: Track; at: number };

export class Fetcher {
    private readonly dir: string;
    private readonly cacheFile: string;
    private readonly resolver: Resolver;
    private cache: Record<string, CacheEntry> = {};
    private readonly resolving = new Map<string, Promise<Track>>();
    private readonly downloading = new Map<string, Promise<string>>();
    private readonly previewing = new Map<string, Promise<string>>();
    private readonly progressing = new Map<string, Promise<string>>();
    private readonly settings: Settings;

    constructor(opts: { cacheDir?: string; resolver?: Resolver; settings?: Settings } = {}) {
        this.dir = opts.cacheDir ?? path.join(dataDir, 'temp', 'audio');
        this.cacheFile = path.join(this.dir, 'search-cache.v4.json'); // v4: tracks retain artist metadata for lyrics matching
        this.resolver = opts.resolver ?? defaultResolver();
        this.settings = opts.settings ?? new Settings();
        fs.mkdirSync(this.dir, { recursive: true });
        try { this.cache = JSON.parse(fs.readFileSync(this.cacheFile, 'utf8')); } catch { /* no/corrupt cache: start empty */ }
    }

    resolve(keyword: string): Promise<Track> {
        const key = normalizeQuery(keyword);
        if (!key) return Promise.reject(new Error('Empty search keyword'));
        const hit = this.cache[key];
        if (hit) {
            const track = { ...hit.track };
            if (Date.now() - hit.at > this.settings.get('streamTtlHours') * 3_600_000) delete track.streamUrl;
            log('resolve:cache', { q: key, source: track.source, title: track.title, partial: track.partial ?? false, dur: track.durationSec });
            return Promise.resolve(track);
        }
        let p = this.resolving.get(key);
        if (!p) {
            const t0 = Date.now();
            log('resolve:start', { q: key });
            p = this.resolver.resolve(keyword).then(h => toTrack(h, keyword)).then(track => {
                log('resolve:done', { q: key, source: track.source, title: track.title, partial: track.partial ?? false, dur: track.durationSec, ms: Date.now() - t0 });
                this.cache[key] = { track, at: Date.now() };
                try { // .part: already skipped by the offline list and eviction if a crash leaves it behind
                    fs.writeFileSync(`${this.cacheFile}.part`, JSON.stringify(this.cache));
                    fs.renameSync(`${this.cacheFile}.part`, this.cacheFile);
                } catch { /* cache is best-effort */ }
                return track;
            }, e => {
                log('resolve:fail', { q: key, err: String(e), ms: Date.now() - t0 });
                throw e;
            }).finally(() => this.resolving.delete(key));
            this.resolving.set(key, p);
        }
        return p;
    }

    /**
     * A clip (already downloaded) to play while the full track loads, or undefined. Never rejects.
     * Prefers the first ~1MB (~60s) of the resolved track when its URL only serves that much (youtubei); otherwise
     * Only returns a clip that starts from byte 0 of the song (youtubei partial). Deezer/iTunes chorus
     * excerpts are excluded because they start mid-song and produce a confusing position when the full
     * file swaps in.
     */
    async preview(keyword: string): Promise<{ track: Track; file: string } | undefined> {
        try {
            const resolved = await this.resolve(keyword).catch(() => undefined);
            if (resolved?.partial) {
                const id = `preview-${resolved.id}`; // never matches the full file's `<id>.` prefix in cachedFile
                let file = this.cachedFile({ ...resolved, id });
                let { streamUrl, streamHeaders } = resolved;
                if (!file && !streamUrl) { // cache entry older than streamTtlHours: the URL was dropped
                    const hit = await this.resolver.resolve(keyword);
                    if (hit.partial && hit.id === resolved.id) ({ streamUrl, streamHeaders } = hit);
                }
                if (!file && streamUrl) {
                    let p = this.previewing.get(id); // one .part file per id
                    if (!p) {
                        p = this.fetchStream(streamUrl, streamHeaders, id, true).finally(() => this.previewing.delete(id));
                        this.previewing.set(id, p);
                    }
                    file = await p;
                }
                if (file) {
                    log('preview:partial', { q: keyword, id: resolved.id, source: resolved.source });
                    return { track: resolved, file };
                }
            }
            log('preview:none', { q: keyword, reason: resolved ? 'not_partial' : 'resolve_failed' });
            return undefined;
        } catch {
            return undefined;
        }
    }

    cachedFile(track: Track): string | undefined {
        const name = fs.readdirSync(this.dir).find(f => f.startsWith(track.id + '.') && !f.endsWith('.part'));
        return name && path.join(this.dir, name);
    }

    /** Every fully downloaded song, sorted by title. Reads only local disk, so it works offline. */
    cachedTracks(): Track[] {
        const known = new Map(Object.values(this.cache).map(e => [e.track.id, e.track]));
        return fs.readdirSync(this.dir, { withFileTypes: true })
            .filter(f => f.isFile() && !f.name.startsWith('.') && !f.name.startsWith('preview-') && !/\.(part|json)$/.test(f.name))
            .map(f => path.parse(f.name).name)
            .map(id => known.get(id) ?? { id, title: id }) // search cache lost or bumped: the id still plays
            .sort((a, b) => a.title.localeCompare(b.title));
    }

    ensureFile(track: Track): Promise<string> {
        const done = this.cachedFile(track);
        if (done) return Promise.resolve(done);
        const progressive = this.progressing.get(track.id);
        if (progressive) return progressive.catch(() => this.ensureFile(track));
        let p = this.downloading.get(track.id);
        if (!p) {
            p = this.download(track)
                .then(f => {
                    // the preview clip is dead weight once the full file exists (an open player keeps its handle)
                    const preview = this.cachedFile({ ...track, id: `preview-${track.id}` });
                    if (preview) remove(preview);
                    this.evictBySize();
                    return f;
                })
                .finally(() => this.downloading.delete(track.id));
            this.downloading.set(track.id, p);
        }
        return p;
    }

    prefetch(track: Track): void {
        this.ensureFile(track).catch(() => { /* best-effort */ });
    }

    /** Feed a verified range stream to the player while atomically building its cache file. */
    async progressiveFile(track: Track): Promise<ProgressiveFile | undefined> {
        const cached = this.cachedFile(track);
        if (cached || this.downloading.has(track.id)) return undefined; // ensureFile joins the download in flight
        if (!track.streamUrl || track.partial || /\.m3u8(?:\?|$)/i.test(track.streamUrl)) return undefined;

        const controller = new AbortController();
        const input = new PassThrough();
        input.on('error', () => {}); // decoder exit / cancellation is handled by the player and complete promise
        const part = path.join(this.dir, `${track.id}.stream.part`);
        let fd: number | undefined;
        let ownsPart = false;
        let finished = false;
        const cancel = () => controller.abort();
        const request = async (from: number) => {
            const res = await fetch(track.streamUrl!, {
                headers: { 'User-Agent': UA, ...track.streamHeaders, Range: `bytes=${from}-${from + CHUNK - 1}` },
                signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)])
            });
            const match = /bytes (\d+)-(\d+)\/(\d+)/i.exec(res.headers.get('content-range') ?? '');
            if (res.status !== 206 || !match || Number(match[1]) !== from) {
                res.body?.cancel().catch(() => {});
                throw new Error(`invalid range response (${res.status})`);
            }
            const bytes = Buffer.from(await res.arrayBuffer());
            const end = Number(match[2]);
            const total = Number(match[3]);
            if (!bytes.length || bytes.length !== end - from + 1 || bytes.length > CHUNK || end >= total) throw new Error('invalid range length');
            return { bytes, total, contentType: res.headers.get('content-type') };
        };

        try {
            const first = await request(0);
            fd = fs.openSync(part, 'w');
            ownsPart = true;
            const firstExt = extFor(first.contentType, track.streamUrl);
            const dest = path.join(this.dir, `${track.id}.${firstExt}`);
            fs.writeSync(fd, first.bytes, 0, first.bytes.length, 0);
            input.write(first.bytes);
            let pos = first.bytes.length;

            const complete = (async () => {
                try {
                    while (pos < first.total) {
                        const starts: number[] = [];
                        for (let n = 0; n < PARALLEL && pos < first.total; n++, pos += CHUNK) starts.push(pos);
                        const chunks = await Promise.all(starts.map(request));
                        for (let i = 0; i < chunks.length; i++) {
                            const offset = starts[i];
                            const bytes = chunks[i].bytes;
                            if (bytes.length !== Math.min(CHUNK, first.total - offset)) throw new Error('short stream chunk');
                            fs.writeSync(fd!, bytes, 0, bytes.length, offset);
                            if (!input.destroyed && !input.write(bytes)) {
                                await new Promise<void>(resolve => {
                                    const done = () => { input.off('drain', done); input.off('close', done); resolve(); };
                                    input.once('drain', done);
                                    input.once('close', done);
                                });
                            }
                        }
                    }
                    fs.closeSync(fd!); fd = undefined;
                    fs.renameSync(part, dest);
                    this.evictBySize();
                    finished = true;
                    input.end();
                    return dest;
                } catch (e) {
                    controller.abort(); // stop sibling range requests in the current window
                    input.destroy(e as Error);
                    throw e;
                } finally {
                    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* already closed */ } fd = undefined; }
                    if (!finished) remove(part);
                }
            })();
            this.progressing.set(track.id, complete);
            void complete.then(
                () => { if (this.progressing.get(track.id) === complete) this.progressing.delete(track.id); },
                () => { if (this.progressing.get(track.id) === complete) this.progressing.delete(track.id); }
            );
            void complete.catch(() => {});
            return { input, complete, cancel };
        } catch (e) {
            if (fd !== undefined) try { fs.closeSync(fd); } catch { /* already closed */ }
            if (ownsPart) remove(part);
            input.destroy(e as Error);
            return undefined;
        }
    }

    private async download(track: Track): Promise<string> {
        // Fast path: pull the resolved direct URL ourselves (~0.5s). A URL that died since the resolver probed it (or
        // a cached one) is replaced by re-resolving (usually ~1s); the file keeps the original track id.
        let t = track;
        // partial URLs (youtubei) cannot deliver the whole file: straight to the yt-dlp download below
        for (let attempt = 0; t.streamUrl && !t.partial && attempt < 3; attempt++) {
            log('download:direct', { id: track.id, attempt, url: t.streamUrl.slice(-60) });
            try { return await this.fetchStream(t.streamUrl, t.streamHeaders, track.id); } catch (e) {
                log('download:direct:fail', { id: track.id, attempt, err: String(e) });
            }
            if (attempt < 2) {
                t = await this.resolver.resolve(track.query ?? track.webUrl ?? track.title)
                    .then(h => toTrack(h, track.query ?? track.title))
                    .catch(() => ({ ...t, streamUrl: undefined }));
                if (t.partial) break; // re-resolving only produced another partial URL
            }
        }
        // Last resort: let yt-dlp download the page URL (3-9s). Sources without a page URL have nothing left to try.
        const page = track.webUrl ?? t.webUrl;
        if (page) {
            try { return await this.downloadWithYtDlp(page, track.id); } catch (ytdlpErr) {
                // yt-dlp failed: race non-partial sources (SoundCloud, lastResort) for a full stream URL.
                log('download:fallback', { id: track.id, reason: String(ytdlpErr).slice(0, 120) });
                const alt = await this.resolver.resolveNonPartial(track.query ?? track.title).catch(() => undefined);
                if (alt) {
                    log('download:fallback:hit', { id: track.id, source: alt.source, title: alt.title });
                    if (alt.streamUrl) return this.fetchStream(alt.streamUrl, alt.streamHeaders, track.id);
                    if (alt.webUrl) return this.downloadWithYtDlp(alt.webUrl, track.id);
                }
                throw ytdlpErr;
            }
        }
        throw new Error(`Could not download "${track.title}" (${track.source ?? 'unknown source'})`);
    }

    private async downloadWithYtDlp(page: string, id: string): Promise<string> {
        const part = path.join(this.dir, `${id}.ytdlp.part`); // dir, not file: yt-dlp picks the extension
        remove(part);
        fs.mkdirSync(part, { recursive: true });
        const t0 = Date.now();
        log('ytdlp:start', { id, page: page.slice(-80) });
        try {
            const args = [
                page, '--no-playlist', '--no-warnings', '--no-check-formats', '--no-cache-dir',
                '-f', 'bestaudio[ext=m4a]/bestaudio',
                ...(process.platform === 'linux' && !fs.existsSync(path.join(resourcesDir, 'ffmpeg')) ? [] : ['--ffmpeg-location', resourcesDir]),
                '-o', path.join(part, `${id}.%(ext)s`)
            ];
            // default client only: web_embedded stopped offering audio-only formats, so trying it first just cost ~3s
            await runYtDlp(args, 120_000);
            const file = fs.readdirSync(part).find(f => !f.endsWith('.part'));
            if (!file) throw new Error(`yt-dlp produced no file for ${id}`);
            const dest = path.join(this.dir, file);
            fs.renameSync(path.join(part, file), dest);
            log('ytdlp:done', { id, file, ms: Date.now() - t0 });
            return dest;
        } catch (e) {
            log('ytdlp:fail', { id, err: String(e), ms: Date.now() - t0 });
            throw e;
        } finally {
            remove(part);
        }
    }

    private async fetchStream(url: string, headers: Record<string, string> | undefined, id: string, firstChunkOnly = false): Promise<string> {
        const t0 = Date.now();
        log('stream:start', { id, firstOnly: firstChunkOnly });
        const part = path.join(this.dir, `${id}.part`);
        const fd = fs.openSync(part, 'w');
        const get = async (from: number) => {
            const res = await fetch(url, {
                headers: { 'User-Agent': UA, ...headers, Range: `bytes=${from}-${from + CHUNK - 1}` },
                signal: AbortSignal.timeout(30_000)
            });
            if (res.status !== 206 && res.status !== 200) throw new Error(`stream HTTP ${res.status}`);
            const buf = Buffer.from(await res.arrayBuffer());
            if (!buf.length) throw new Error('empty stream chunk');
            return { res, buf };
        };
        try {
            // first chunk tells us the total size and the file type; the rest is fetched PARALLEL at a time
            const { res, buf: first } = await get(0);
            const ext = extFor(res.headers.get('content-type'), url);
            fs.writeSync(fd, first, 0, first.length, 0);
            const m = /\/(\d+)$/.exec(res.headers.get('content-range') ?? '');
            const total = res.status === 200 ? first.length : m ? Number(m[1]) : first.length;
            const starts: number[] = [];
            if (!firstChunkOnly) for (let pos = first.length; pos < total; pos += CHUNK) starts.push(pos);
            let next = 0;
            await Promise.all(Array.from({ length: Math.min(PARALLEL, starts.length) }, async () => {
                while (next < starts.length) {
                    const pos = starts[next++];
                    const { buf } = await get(pos);
                    if (buf.length !== Math.min(CHUNK, total - pos)) throw new Error('short stream chunk');
                    fs.writeSync(fd, buf, 0, buf.length, pos);
                }
            }));
            fs.closeSync(fd);
            const dest = path.join(this.dir, `${id}.${ext}`);
            fs.renameSync(part, dest);
            log('stream:done', { id, bytes: total, ms: Date.now() - t0 });
            return dest;
        } catch (e) {
            try { fs.closeSync(fd); } catch { /* already closed */ }
            remove(part);
            log('stream:fail', { id, err: String(e), ms: Date.now() - t0 });
            throw e;
        }
    }

    private evictBySize(): void {
        const capBytes = this.settings.get('cacheSizeMb') * 1_048_576;
        if (!capBytes) return; // 0 = unlimited
        const cacheBasename = path.basename(this.cacheFile);
        const files: { p: string; size: number; mtime: number }[] = [];
        for (const f of fs.readdirSync(this.dir)) {
            if (f.endsWith('.part') || f === cacheBasename) continue;
            const p = path.join(this.dir, f);
            try { const st = fs.statSync(p); files.push({ p, size: st.size, mtime: st.mtimeMs }); } catch { /* deleted mid-scan */ }
        }
        let total = files.reduce((s, f) => s + f.size, 0);
        if (total <= capBytes) return;
        files.sort((a, b) => a.mtime - b.mtime); // oldest first
        for (const f of files) {
            if (total <= capBytes) break;
            try { fs.unlinkSync(f.p); total -= f.size; } catch { /* already gone */ }
        }
    }
}
