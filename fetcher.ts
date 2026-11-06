import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { appDir } from './paths';

export interface Track { id: string; title: string; durationSec?: number; webUrl: string; streamUrl?: string }

const win = process.platform === 'win32';
const STREAM_TTL_MS = 60 * 60 * 1000; // googlevideo urls live ~6h; trust them for 1h
const CHUNK = 10 * 1024 * 1024;       // googlevideo throttles unranged/large requests

function ytDlpName(): string {
    return process.platform === 'darwin' ? 'yt-dlp_macos' : win ? 'yt-dlp.exe' : 'yt-dlp_linux';
}

/** YTDLP_BIN overrides the pinned binary (tests, or a faster-starting system install). */
function ytDlp(): string {
    return process.env.YTDLP_BIN || path.join(appDir, 'resources', ytDlpName());
}

function run(args: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
        execFile(ytDlp(), args, { maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
            if (err) reject(new Error(`yt-dlp failed: ${String(stderr).trim().split('\n').pop() || err.message}`));
            else resolve(String(stdout));
        });
    });
}

export const normalizeQuery = (q: string): string => q.trim().toLowerCase().replace(/\s+/g, ' ');

type CacheEntry = { track: Track; at: number };

export class Fetcher {
    private readonly dir: string;
    private readonly cacheFile: string;
    private cache: Record<string, CacheEntry> = {};
    private readonly resolving = new Map<string, Promise<Track>>();
    private readonly downloading = new Map<string, Promise<string>>();

    constructor(opts: { cacheDir?: string } = {}) {
        this.dir = opts.cacheDir ?? path.join(appDir, 'temp', 'audio');
        this.cacheFile = path.join(this.dir, 'search-cache.v2.json');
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
            p = this.lookup(keyword).then(track => {
                this.cache[key] = { track, at: Date.now() };
                try { fs.writeFileSync(this.cacheFile, JSON.stringify(this.cache)); } catch { /* cache is best-effort */ }
                return track;
            }).finally(() => this.resolving.delete(key));
            this.resolving.set(key, p);
        }
        return p;
    }

    private lookup(keyword: string): Promise<Track> {
        return this.extract(/^https?:\/\//i.test(keyword) ? keyword : `ytsearch1:${keyword}`);
    }

    /** `target` is a `ytsearch1:...` query or a watch URL. */
    private async extract(target: string): Promise<Track> {
        // One extraction: search + format selection + printed fields. -O implies simulate (no download).
        // web_embedded: its googlevideo URLs work for plain HTTP clients (ffplay, fetch), ~3.5s total. The default
        // TV client's URLs 403 outside yt-dlp (measured), so they are not used for streaming.
        const args = [
            target, '--no-playlist', '--no-warnings', '--no-check-formats', '--no-cache-dir',
            '-f', 'bestaudio[ext=m4a]/bestaudio',
            '-O', '%(id)s', '-O', '%(title)s', '-O', '%(duration)s', '-O', 'urls'
        ];
        let out: string;
        let usable = true;
        try {
            out = await run([...args, '--extractor-args', 'youtube:player_client=web_embedded']);
        } catch {
            // some videos block embedding: default client, no stream URL (caller downloads with yt-dlp instead)
            out = await run(args);
            usable = false;
        }
        const [id, title, dur, streamUrl] = out.split('\n').map(l => l.trim());
        if (!id || !title) throw new Error(`No results for "${target}"`);
        const d = Number(dur);
        return {
            id, title,
            durationSec: dur && Number.isFinite(d) ? d : undefined,
            webUrl: `https://www.youtube.com/watch?v=${id}`,
            streamUrl: usable && streamUrl?.startsWith('http') ? streamUrl : undefined
        };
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

    private async download(track: Track): Promise<string> {
        // Fast path: pull the resolved direct URL ourselves (~0.5s). About half of fresh googlevideo URLs are dead
        // (403) for non-yt-dlp clients, detected on the first chunk; a re-extraction (~3.5s) usually yields a good one.
        let t = track;
        for (let attempt = 0; t.streamUrl && attempt < 3; attempt++) {
            try { return await this.fetchStream(t); } catch { /* dead url */ }
            if (attempt < 2) t = await this.extract(track.webUrl).catch(() => ({ ...t, streamUrl: undefined }));
        }
        // ponytail: yt-dlp download is 3-9s (same coin flip); last resort only
        const part = path.join(this.dir, `${track.id}.ytdlp.part`); // dir, not file: yt-dlp picks the extension
        fs.rmSync(part, { recursive: true, force: true });
        fs.mkdirSync(part);
        try {
            await run([
                track.webUrl, '--no-playlist', '--no-warnings', '--no-check-formats', '--no-cache-dir',
                '-f', 'bestaudio[ext=m4a]/bestaudio', '--extractor-args', 'youtube:player_client=web_embedded', '-o', path.join(part, `${track.id}.%(ext)s`)
            ]);
            const file = fs.readdirSync(part).find(f => !f.endsWith('.part'));
            if (!file) throw new Error(`yt-dlp produced no file for ${track.id}`);
            const dest = path.join(this.dir, file);
            fs.renameSync(path.join(part, file), dest);
            return dest;
        } finally {
            fs.rmSync(part, { recursive: true, force: true });
        }
    }

    private async fetchStream(track: Track): Promise<string> {
        const url = track.streamUrl!;
        const mime = new URL(url).searchParams.get('mime') ?? '';
        const ext = mime.includes('webm') ? 'webm' : mime.includes('mp4') ? 'm4a' : 'audio';
        const dest = path.join(this.dir, `${track.id}.${ext}`);
        const part = dest + '.part';
        const fd = fs.openSync(part, 'w');
        try {
            for (let pos = 0, total = Infinity; pos < total;) {
                const res = await fetch(url, { headers: { Range: `bytes=${pos}-${pos + CHUNK - 1}` } });
                if (res.status !== 206 && res.status !== 200) throw new Error(`stream HTTP ${res.status}`);
                const buf = Buffer.from(await res.arrayBuffer());
                if (!buf.length) throw new Error('empty stream chunk');
                fs.writeSync(fd, buf);
                const m = /\/(\d+)$/.exec(res.headers.get('content-range') ?? '');
                total = res.status === 200 ? buf.length : m ? Number(m[1]) : pos + buf.length;
                pos += buf.length;
            }
            fs.closeSync(fd);
            fs.renameSync(part, dest);
            return dest;
        } catch (e) {
            try { fs.closeSync(fd); } catch { /* already closed */ }
            fs.rmSync(part, { force: true });
            throw e;
        }
    }

    prefetch(track: Track): void {
        this.ensureFile(track).catch(() => { /* best-effort */ });
    }
}
