/**
 * Network benchmark for the non-YouTube sources (NOT part of `npm test`).
 *   npx tsx scripts/bench-sources.ts
 * Env: BENCH_SOURCES=audius,itunes-preview  BENCH_QUERIES=3 (first N)  BENCH_GAP_MS=1000  BENCH_FFPLAY=0  BENCH_OUT=file.json
 * Never touches YouTube. Sequential, >=1s between requests. Exits 0 with a message when offline.
 */
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Source, SourceHit } from '../sources/types';
import { AudiusSource } from '../sources/audius';
import { SoundCloudSource } from '../sources/soundcloud';
import { InternetArchiveSource } from '../sources/internetarchive';
import { JamendoSource } from '../sources/jamendo';
import { DeezerPreviewSource } from '../sources/deezer';
import { ItunesPreviewSource } from '../sources/itunes';
import { OpenverseSource } from '../sources/openverse';
import { overlap, UA } from '../sources/http';

const QUERIES = ['radiohead creep', 'daft punk around the world', 'justice genesis', 'adele hello', 'bad bunny tití me preguntó',
    'bach cello suite no 1', 'lofi hip hop', 'burial archangel', 'nina simone feeling good', 'the beatles let it be'];
const ALL: Source[] = [new AudiusSource(), new SoundCloudSource(), new InternetArchiveSource(), new JamendoSource(),
    new DeezerPreviewSource(), new ItunesPreviewSource(), new OpenverseSource()];
const GAP = Number(process.env.BENCH_GAP_MS ?? 1000);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const FFPLAY = path.join(__dirname, '..', 'resources', 'ffplay');

interface Row { source: string; query: string; ms: number; hit?: SourceHit; error?: string; overlap?: number; verdict?: string;
    fetchStatus?: number; mbps?: number; fetchNote?: string; ffplayOk?: boolean }

async function rangeFetch(h: SourceHit): Promise<Pick<Row, 'fetchStatus' | 'mbps' | 'fetchNote'>> {
    const t0 = Date.now();
    try {
        const res = await fetch(h.streamUrl!, { headers: { Range: 'bytes=0-1048575', 'User-Agent': UA, ...h.streamHeaders }, signal: AbortSignal.timeout(8000) });
        const type = res.headers.get('content-type') ?? '';
        const buf = Buffer.from(await res.arrayBuffer());
        const hls = /mpegurl/i.test(type) || buf.subarray(0, 7).toString() === '#EXTM3U';
        const okStatus = res.status === 200 || res.status === 206;
        return { fetchStatus: res.status, mbps: +(buf.length / 1e6 / ((Date.now() - t0) / 1000)).toFixed(2),
            fetchNote: hls ? 'HLS playlist' : !okStatus ? 'bad status' : type.startsWith('audio') || /octet|mpeg|mp4/.test(type) ? undefined : `type ${type}` };
    } catch (e) { return { fetchStatus: 0, fetchNote: (e as Error).name === 'TimeoutError' ? 'timeout' : (e as Error).message }; }
}

function ffplay4s(url: string): Promise<boolean> {
    return new Promise(resolve => {
        const p = spawn(FFPLAY, ['-nodisp', '-autoexit', '-volume', '0', '-loglevel', 'error', '-user_agent', UA, '-i', url], { stdio: 'ignore' });
        let done = false;
        const fin = (ok: boolean) => { if (!done) { done = true; clearTimeout(t); p.kill('SIGKILL'); resolve(ok); } };
        const t = setTimeout(() => fin(true), 4000);
        p.on('exit', () => fin(false));
        p.on('error', () => fin(false));
    });
}

function judge(query: string, h: SourceHit): { overlap: number; verdict: string } {
    const o = overlap(query, `${h.artist ?? ''} ${h.title}`);
    const alt = /remix|cover|karaoke|tribute|live|instrumental|version|rework|edit\b/i.test(h.title) && !/remix|cover|live|version|edit/i.test(query);
    // heuristic only: docs/sources.md verdicts were checked by hand against the printed top hits
    return { overlap: +o.toFixed(2), verdict: o < 0.75 ? 'wrong' : alt ? 'cover-or-remix' : 'right' };
}

async function main() {
    try { await fetch('https://archive.org/robots.txt', { signal: AbortSignal.timeout(4000) }); }
    catch { console.log('bench-sources: no network, skipping (exit 0)'); return; }
    const only = process.env.BENCH_SOURCES?.split(',');
    const queries = QUERIES.slice(0, Number(process.env.BENCH_QUERIES ?? QUERIES.length));
    const rows: Row[] = [];
    for (const src of ALL.filter(s => !only || only.includes(s.name))) {
        if (src.name === 'jamendo' && !process.env.JAMENDO_CLIENT_ID) { console.log('jamendo: skipped (JAMENDO_CLIENT_ID not set)'); continue; }
        for (const query of queries) {
            const row: Row = { source: src.name, query, ms: 0 };
            const t0 = Date.now();
            try { row.hit = await src.search(query); } catch (e) { row.error = (e as Error).message; }
            row.ms = Date.now() - t0;
            if (row.hit) Object.assign(row, judge(query, row.hit));
            await sleep(GAP);
            if (row.hit?.streamUrl) {
                Object.assign(row, await rangeFetch(row.hit));
                await sleep(GAP);
                if (process.env.BENCH_FFPLAY !== '0' && fs.existsSync(FFPLAY)) row.ffplayOk = await ffplay4s(row.hit.streamUrl);
            }
            rows.push(row);
            console.log(`${src.name.padEnd(16)} ${query.padEnd(28)} ${String(row.ms).padStart(5)}ms ${(row.verdict ?? (row.error ? 'ERR' : 'none')).padEnd(14)} ` +
                `${row.fetchStatus ?? '-'} ${row.mbps ?? '-'}MB/s ffplay=${row.ffplayOk ?? '-'} ${row.fetchNote ?? ''} | ${row.hit ? `${row.hit.artist} - ${row.hit.title}` : row.error ?? ''}`);
        }
    }
    console.log('\nsource            median ms  right  playable(range)  playable(ffplay)  errors');
    for (const name of [...new Set(rows.map(r => r.source))]) {
        const rs = rows.filter(r => r.source === name);
        const ms = rs.map(r => r.ms).sort((a, b) => a - b);
        const right = rs.filter(r => r.verdict === 'right');
        console.log(`${name.padEnd(17)} ${String(ms[Math.floor(ms.length / 2)]).padStart(8)}  ${right.length}/${rs.length}    ` +
            `${right.filter(r => (r.fetchStatus === 200 || r.fetchStatus === 206) && !r.fetchNote).length}/${rs.length}              ${right.filter(r => r.ffplayOk).length}/${rs.length}              ${rs.filter(r => r.error).length}`);
    }
    if (process.env.BENCH_OUT) fs.writeFileSync(process.env.BENCH_OUT, JSON.stringify(rows, null, 1));
}

main().catch(e => { console.error('bench-sources failed:', e); process.exit(1); });
