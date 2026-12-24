/**
 * YouTube spike bench (hits the network, NOT part of `npm test`). Sequential, >=2s between extractions, hard budget.
 *   BENCH=ytdlp     NIGHTLY_BIN=/tmp/ytnightly/x/yt-dlp_macos YTDLP_RUNS=1 tsx scripts/bench-youtube.ts   (pinned vs nightly, interleaved)
 *   BENCH=youtubei  YT_RUNS=1 [YT_CLIENT=ANDROID]                                                     (youtubei.js, 4 queries x runs)
 *   BENCH=clients   YT_CLIENTS=WEB,ANDROID,IOS,TV,WEB_EMBEDDED,YTMUSIC                                (one query, several clients)
 * Each extraction prints one JSON line. MAX_EXTRACTIONS (default 8) caps the total.
 */
import { execFile, spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { mpvBin } from '../mpv';
import { appDir } from '../paths';
import { YoutubeiSource, YtClient } from '../sources/youtubei';

const QUERIES = ['radiohead creep', 'daft punk around the world', 'justice genesis', 'adele hello'].slice(0, Number(process.env.Q_COUNT ?? 4));
const MAX = Number(process.env.MAX_EXTRACTIONS ?? 8);
const GAP_MS = 2000;
const PINNED = path.join(appDir, 'resources', process.platform === 'darwin' ? 'yt-dlp_macos' : 'yt-dlp');
let used = 0;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : NaN; };

/** Throws once the budget is spent; waits the courtesy gap before each extraction. */
async function gate() {
    if (used >= MAX) throw new Error(`extraction budget ${MAX} exhausted`);
    if (used++) await sleep(GAP_MS);
}

async function probe(url: string) {
    const t = Date.now();
    try {
        const r = await fetch(url, { headers: { Range: 'bytes=0-1048575' } });
        const buf = r.status === 206 || r.status === 200 ? Buffer.from(await r.arrayBuffer()) : undefined;
        if (buf && process.env.KEEP_CHUNK) fs.writeFileSync(process.env.KEEP_CHUNK, buf);
        return { status: r.status, dlMs: Date.now() - t, bytes: buf?.length ?? 0 };
    } catch (e) { return { status: -1, dlMs: Date.now() - t, bytes: 0, err: String(e) }; }
}

/** 'alive' = played 4s, else the mpv errors / exit code. MPV_ARGS adds extra options (e.g. --user-agent=X). */
function mpvAlive(url: string): Promise<string> {
    return new Promise(resolve => {
        const p = spawn(mpvBin(), ['--no-config', '--no-video', '--ao=null', '--length=4', '--msg-level=all=error', ...(process.env.MPV_ARGS?.split(' ').filter(Boolean) ?? []), url], { stdio: ['ignore', 'pipe', 'ignore'] });
        let err = '', dead = false;
        p.stdout!.on('data', d => { err += d; }); // mpv logs to stdout
        const t = setTimeout(() => { if (!dead) resolve('alive'); p.kill('SIGKILL'); }, 8000);
        p.on('exit', c => { dead = true; clearTimeout(t); setTimeout(() => resolve(c === 0 ? 'alive' : `dead code=${c} ${err.trim().slice(-200)}`), 50); });
    });
}

function ytdlp(bin: string, query: string): Promise<{ ms: number; id: string; dur: string; url: string }> {
    const t = Date.now();
    const args = [`ytsearch1:${query}`, '-O', '%(id)s', '-O', '%(duration)s', '-O', 'urls', '-f', 'bestaudio[ext=m4a]/bestaudio',
        '--no-playlist', '--no-warnings', '--no-check-formats', '--no-cache-dir', '--extractor-args', 'youtube:player_client=web_embedded'];
    return new Promise((res, rej) => execFile(bin, args, { maxBuffer: 1 << 24 }, (err, out, serr) => {
        if (err) return rej(new Error(String(serr).trim().split('\n').pop()));
        const [id, dur, url] = String(out).split('\n');
        res({ ms: Date.now() - t, id, dur, url });
    }));
}

const THROTTLE = /429|bot|sign in|confirm|too many/i;
const line = (o: object) => console.log(JSON.stringify(o));

async function benchYtdlp() {
    const nightly = process.env.NIGHTLY_BIN;
    if (!nightly) throw new Error('set NIGHTLY_BIN');
    const runs = Number(process.env.YTDLP_RUNS ?? 1);
    const stats: Record<string, { ms: number[]; dead: number; n: number }> = {};
    for (let r = 0; r < runs; r++) for (const q of QUERIES) for (const [label, bin] of [['pinned', PINNED], ['nightly', nightly]]) {
        await gate();
        try {
            const x = await ytdlp(bin, q);
            const p = await probe(x.url);
            const s = stats[label] ??= { ms: [], dead: 0, n: 0 };
            s.ms.push(x.ms); s.n++; if (p.status !== 206) s.dead++;
            line({ label, q, run: r, extractMs: x.ms, id: x.id, probe: p });
        } catch (e) {
            line({ label, q, run: r, error: String(e) });
            if (THROTTLE.test(String(e))) { console.error('throttling suspected, stopping'); return summary(stats); }
        }
    }
    summary(stats);
}

function summary(stats: Record<string, { ms: number[]; dead: number; n: number }>) {
    for (const [k, s] of Object.entries(stats)) console.log(`${k}: n=${s.n} medianMs=${median(s.ms)} dead=${s.dead}/${s.n}`);
}

async function one(src: YoutubeiSource, label: string, q: string, run: number, ff: boolean) {
    await gate();
    const t = Date.now();
    try {
        const hit = await src.search(q);
        const ms = Date.now() - t;
        if (!hit?.streamUrl) return line({ label, q, run, resolveMs: ms, error: 'no streamUrl', title: hit?.title });
        const p = await probe(hit.streamUrl);
        // mpv straight on the URL (it sends no/open-ended Range, which googlevideo 403s for some clients), and on the 1MB bounded-Range chunk (what Fetcher does)
        const chunk = path.join(os.tmpdir(), 'bench-chunk.m4a');
        process.env.KEEP_CHUNK = chunk;
        const p2 = ff && p.status === 206 ? await probe(hit.streamUrl) : p;
        const alive = ff && p.status === 206 ? await mpvAlive(hit.streamUrl) : undefined;
        const aliveFile = ff && p2.status === 206 ? await mpvAlive(chunk) : undefined;
        line({ label, q, run, resolveMs: ms, id: hit.id, title: hit.title, artist: hit.artist, dur: hit.durationSec, probe: p, mpv4sUrl: alive, mpv4sChunkFile: aliveFile,
            itag: new URL(hit.streamUrl).searchParams.get('itag'), mime: new URL(hit.streamUrl).searchParams.get('mime') });
    } catch (e) {
        line({ label, q, run, resolveMs: Date.now() - t, error: String(e).slice(0, 200) });
        if (THROTTLE.test(String(e))) throw e;
    }
}

async function main() {
    const mode = process.env.BENCH ?? 'ytdlp';
    if (mode === 'ytdlp') return benchYtdlp();
    if (mode === 'youtubei') {
        const src = new YoutubeiSource(process.env.YT_CLIENT ? [process.env.YT_CLIENT as YtClient] : undefined);
        // warm: first call downloads player.js; not counted separately, shows up in run 0's resolveMs of the first query
        for (let r = 0; r < Number(process.env.YT_RUNS ?? 1); r++) for (const q of QUERIES) await one(src, process.env.YT_CLIENT ?? 'default', q, r, true);
    } else if (mode === 'clients') {
        for (const c of (process.env.YT_CLIENTS ?? 'WEB,ANDROID,IOS,TV,WEB_EMBEDDED,YTMUSIC').split(',')) await one(new YoutubeiSource([c as YtClient]), c, QUERIES[0], 0, true);
    }
    console.log(`extractions used: ${used}/${MAX}`);
}

main().catch(e => { console.error(String(e)); process.exit(1); });
