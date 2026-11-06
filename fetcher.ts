import fs from 'fs';
import path from 'path';
import { appDir } from './paths';
import { Resolver } from './resolver';
import { defaultResolver } from './sources';
import { UA } from './sources/http';
import type { SourceHit } from './sources/types';
import { runYtDlp } from './sources/ytdlp';

export interface Track {
    id: string;                              // cache key and file name: bare id for YouTube, `<source>-<id>` otherwise
    title: string;
    durationSec?: number;
    webUrl?: string;                         // page URL a yt-dlp download can use
    streamUrl?: string;                      // plain-HTTP fetchable audio (probed by the resolver)
    streamHeaders?: Record<string, string>;
    source?: string;
    query?: string;                          // what the user asked for, to re-resolve when the stream URL dies
}

const STREAM_TTL_MS = 60 * 60 * 1000; // googlevideo urls live ~6h; trust them for 1h
const CHUNK = 10 * 1024 * 1024;       // googlevideo throttles unranged/large requests
const resourcesDir = path.join(appDir, 'resources');

export const normalizeQuery = (q: string): string => q.trim().toLowerCase().replace(/\s+/g, ' ');

const safeId = (s: string) => s.replace(/[^\w.-]/g, '_');

function toTrack(hit: SourceHit, query: string): Track {
    return {
        id: hit.source === 'youtube' ? hit.id : `${safeId(hit.source)}-${safeId(hit.id)}`,
        title: hit.title, durationSec: hit.durationSec,
        webUrl: hit.webUrl, streamUrl: hit.streamUrl, streamHeaders: hit.streamHeaders,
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

    constructor(opts: { cacheDir?: string; resolver?: Resolver } = {}) {
        this.dir = opts.cacheDir ?? path.join(appDir, 'temp', 'audio');
        this.cacheFile = path.join(this.dir, 'search-cache.v3.json'); // v3: tracks carry source/headers (v2 held yt-dlp-only shapes)
        this.resolver = opts.resolver ?? defaultResolver();
        fs.mkdirSync(this.dir, { recursive: true });
        try { this.cache = JSON.parse(fs.readFileSync(this.cacheFile, 'utf8')); } catch { /* no/corrupt cache: start empty */ }
    }

    resolve(keyword: string): Promise<Track> {
        const key = normalizeQuery(keyword);
        if (!key) return Promise.reject(new Error('Empty search keyword'));
        const hit = this.cache[key];
        if (hit) {
            const track = { ...hit.track };
            if (Date.now() - hit.at > STREAM_TTL_MS) delete track.streamUrl;
            return Promise.resolve(track);
        }
        let p = this.resolving.get(key);
        if (!p) {
            p = this.resolver.resolve(keyword).then(h => toTrack(h, keyword)).then(track => {
                this.cache[key] = { track, at: Date.now() };
                try { fs.writeFileSync(this.cacheFile, JSON.stringify(this.cache)); } catch { /* cache is best-effort */ }
                return track;
            }).finally(() => this.resolving.delete(key));
            this.resolving.set(key, p);
        }
        return p;
    }

    /** A short clip (already downloaded) to play while the full track loads, or undefined. Never rejects. */
    async preview(keyword: string): Promise<{ track: Track; file: string } | undefined> {
        try {
            const hit = await this.resolver.preview(keyword);
            if (!hit?.streamUrl) return undefined;
            const track = toTrack(hit, keyword);
            const file = this.cachedFile(track) ?? await this.fetchStream(hit.streamUrl, hit.streamHeaders, track.id);
            return { track, file };
        } catch {
            return undefined;
        }
    }

    cachedFile(track: Track): string | undefined {
        const name = fs.readdirSync(this.dir).find(f => f.startsWith(track.id + '.') && !f.endsWith('.part'));
        return name && path.join(this.dir, name);
    }

    ensureFile(track: Track): Promise<string> {
        const done = this.cachedFile(track);
        if (done) return Promise.resolve(done);
        let p = this.downloading.get(track.id);
        if (!p) {
            p = this.download(track).finally(() => this.downloading.delete(track.id));
            this.downloading.set(track.id, p);
        }
        return p;
    }

    prefetch(track: Track): void {
        this.ensureFile(track).catch(() => { /* best-effort */ });
    }

    private async download(track: Track): Promise<string> {
        // Fast path: pull the resolved direct URL ourselves (~0.5s). A URL that died since the resolver probed it (or
        // a cached one) is replaced by re-resolving (usually ~1s); the file keeps the original track id.
        let t = track;
        for (let attempt = 0; t.streamUrl && attempt < 3; attempt++) {
            try { return await this.fetchStream(t.streamUrl, t.streamHeaders, track.id); } catch { /* dead url */ }
            if (attempt < 2) {
                t = await this.resolver.resolve(track.query ?? track.webUrl ?? track.title)
                    .then(h => toTrack(h, track.query ?? track.title))
                    .catch(() => ({ ...t, streamUrl: undefined }));
            }
        }
        // Last resort: let yt-dlp download the page URL (3-9s). Sources without a page URL have nothing left to try.
        const page = track.webUrl ?? t.webUrl;
        if (!page) throw new Error(`Could not download "${track.title}" (${track.source ?? 'unknown source'})`);
        return this.downloadWithYtDlp(page, track.id);
    }

    private async downloadWithYtDlp(page: string, id: string): Promise<string> {
        const part = path.join(this.dir, `${id}.ytdlp.part`); // dir, not file: yt-dlp picks the extension
        fs.rmSync(part, { recursive: true, force: true });
        fs.mkdirSync(part);
        try {
            await runYtDlp([
                page, '--no-playlist', '--no-warnings', '--no-check-formats', '--no-cache-dir',
                '-f', 'bestaudio[ext=m4a]/bestaudio', '--ffmpeg-location', resourcesDir,
                '--extractor-args', 'youtube:player_client=web_embedded', '-o', path.join(part, `${id}.%(ext)s`)
            ], 120_000);
            const file = fs.readdirSync(part).find(f => !f.endsWith('.part'));
            if (!file) throw new Error(`yt-dlp produced no file for ${id}`);
            const dest = path.join(this.dir, file);
            fs.renameSync(path.join(part, file), dest);
            return dest;
        } finally {
            fs.rmSync(part, { recursive: true, force: true });
        }
    }

    private async fetchStream(url: string, headers: Record<string, string> | undefined, id: string): Promise<string> {
        const part = path.join(this.dir, `${id}.part`);
        const fd = fs.openSync(part, 'w');
        let ext = 'audio';
        try {
            for (let pos = 0, total = Infinity; pos < total;) {
                const res = await fetch(url, {
                    headers: { 'User-Agent': UA, ...headers, Range: `bytes=${pos}-${pos + CHUNK - 1}` },
                    signal: AbortSignal.timeout(30_000)
                });
                if (res.status !== 206 && res.status !== 200) throw new Error(`stream HTTP ${res.status}`);
                if (pos === 0) ext = extFor(res.headers.get('content-type'), url);
                const buf = Buffer.from(await res.arrayBuffer());
                if (!buf.length) throw new Error('empty stream chunk');
                fs.writeSync(fd, buf);
                const m = /\/(\d+)$/.exec(res.headers.get('content-range') ?? '');
                total = res.status === 200 ? buf.length : m ? Number(m[1]) : pos + buf.length;
                pos += buf.length;
            }
            fs.closeSync(fd);
            const dest = path.join(this.dir, `${id}.${ext}`);
            fs.renameSync(part, dest);
            return dest;
        } catch (e) {
            try { fs.closeSync(fd); } catch { /* already closed */ }
            fs.rmSync(part, { force: true });
            throw e;
        }
    }
}
