import assert from 'assert';
import { spawnSync } from 'child_process';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { Fetcher, normalizeQuery } from '../fetcher';
import { Resolver } from '../resolver';
import { YtDlpYoutubeSource } from '../sources/youtube-ytdlp';
import type { Source } from '../sources/types';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fetcher-'));
const dir = path.join(tmp, 'cache');
const countFile = path.join(tmp, 'calls');

// Fake yt-dlp: search mode prints id/title/duration/url; download mode writes the -o file.
const fake = path.join(tmp, 'fake-ytdlp.js');
fs.writeFileSync(fake, `const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(countFile)}, args.join(' ') + '\\n');
if (args.includes('-O')) { // extraction (search or watch url)
    process.stdout.write('abc123\\nSong Title\\nArtist Name\\n61\\n' + (process.env.FAKE_URL || '') + '\\n');
} else {
    const out = args[args.indexOf('-o') + 1];
    setTimeout(() => fs.writeFileSync(out.replace('%(ext)s', 'm4a'), 'data\\n'), 200);
}
`);
process.env.YTDLP_BIN = fake;
// offline: the only source is the fake yt-dlp above (the default resolver would hit the network)
const mk = (cacheDir: string) => new Fetcher({ cacheDir, resolver: new Resolver({ full: [{ source: new YtDlpYoutubeSource(), hedgeMs: 0 }] }) });
const calls = () => (fs.existsSync(countFile) ? fs.readFileSync(countFile, 'utf8').split('\n').length - 1 : 0);

async function main() {
    assert.strictEqual(normalizeQuery('  Daft   PUNK '), 'daft punk');

    // local server stands in for googlevideo: ranged 206 responses
    const body = Buffer.alloc(1000, 7);
    const srv = http.createServer((req, res) => {
        const [s, e] = /bytes=(\d+)-(\d+)/.exec(String(req.headers.range))!.slice(1).map(Number);
        const end = Math.min(e, body.length - 1);
        res.writeHead(206, { 'content-range': `bytes ${s}-${end}/${body.length}` });
        res.end(body.subarray(s, end + 1));
    }).listen(0);
    await new Promise(r => srv.once('listening', r));
    process.env.FAKE_URL = `http://127.0.0.1:${(srv.address() as { port: number }).port}/v?mime=audio%2Fmp4`;

    const f = mk(dir);
    const [a, b] = await Promise.all([f.resolve('Hello  World'), f.resolve('hello world')]);
    assert.strictEqual(calls(), 1, 'concurrent resolves share one yt-dlp call');
    assert.deepStrictEqual(a, b);
    assert.strictEqual(a.durationSec, 61);
    assert.strictEqual(a.artist, 'Artist Name');
    assert.strictEqual(a.webUrl, 'https://www.youtube.com/watch?v=abc123');
    await f.resolve(' HELLO world ');
    assert.strictEqual(calls(), 1, 'repeat hits cache');
    assert.ok((await mk(dir).resolve('hello world')).streamUrl, 'cache persisted to disk');
    await assert.rejects(f.resolve('   '), /Empty/);

    // a write that dies halfway leaves the previous cache intact
    const cf = path.join(dir, 'search-cache.v4.json');
    const previous = fs.readFileSync(cf, 'utf8');
    const realWrite = fs.writeFileSync;
    fs.writeFileSync = ((file: string, data: string) => {
        realWrite(file, data.slice(0, data.length / 2));
        throw new Error('crash mid-write');
    }) as typeof fs.writeFileSync;
    try { await f.resolve('another song'); } finally { fs.writeFileSync = realWrite; }
    assert.strictEqual(fs.readFileSync(cf, 'utf8'), previous);
    fs.rmSync(`${cf}.part`); // what the crash left behind

    // stale entry keeps id/title but loses streamUrl
    const j = JSON.parse(fs.readFileSync(cf, 'utf8'));
    j['hello world'].at = Date.now() - 2 * 3600e3;
    fs.writeFileSync(cf, JSON.stringify(j));
    const stale = await mk(dir).resolve('hello world');
    assert.strictEqual(stale.streamUrl, undefined);
    assert.strictEqual(stale.title, 'Song Title');

    // download via stream url: de-duped, no leftover .part, ranged chunks reassembled
    assert.strictEqual(f.cachedFile(a), undefined);
    fs.writeFileSync(path.join(dir, 'abc123.part'), 'half');
    assert.strictEqual(f.cachedFile(a), undefined, '.part is never cached');
    const [p1, p2] = [f.ensureFile(a), f.ensureFile(a)];
    assert.strictEqual(p1, p2, 'concurrent ensureFile de-duped');
    const file = await p1;
    assert.strictEqual(fs.statSync(file).size, 1000);
    assert.strictEqual(f.cachedFile(a), file);
    assert.ok(!fs.readdirSync(dir).some(n => n.endsWith('.part')));

    // dead stream url: re-extraction (1 yt-dlp call) yields a good url, no yt-dlp download needed
    const t2 = { ...a, id: 'zzz', streamUrl: 'http://127.0.0.1:1/x' };
    let before = calls();
    const file2 = await f.ensureFile(t2);
    assert.strictEqual(calls(), before + 1, 'one re-extraction, then direct download');
    assert.ok(fs.existsSync(file2));

    // every url dead (the resolver's probe drops the URL, so there is nothing to retry): 1 re-extraction, then
    // the yt-dlp download as last resort
    const saved = process.env.FAKE_URL;
    process.env.FAKE_URL = 'http://127.0.0.1:1/x';
    const t3 = { ...a, id: 'yyy', streamUrl: 'http://127.0.0.1:1/x' };
    before = calls();
    const file3 = await f.ensureFile(t3);
    assert.strictEqual(calls(), before + 2, '1 re-extraction + 1 yt-dlp download');
    assert.ok(file3.endsWith('yyy.m4a') && fs.existsSync(file3));
    const download = fs.readFileSync(countFile, 'utf8').trim().split('\n').pop()!;
    assert.ok(download.includes(' -o ') && !download.includes('player_client'), `download uses the default client: ${download}`);
    process.env.FAKE_URL = saved;
    assert.ok(!fs.readdirSync(dir).some(n => n.endsWith('.part')));

    // partial source (youtubei-style: only the first chunk is fetchable): preview = that chunk, full file = yt-dlp download
    const partialSrc: Source = {
        name: 'partial',
        search: async () => ({ source: 'youtube', id: 'par123', title: 'Partial Song', streamUrl: process.env.FAKE_URL, webUrl: 'https://www.youtube.com/watch?v=par123', partial: true }),
    };
    const pf = new Fetcher({ cacheDir: path.join(tmp, 'c3'), resolver: new Resolver({ full: [{ source: partialSrc, hedgeMs: 0 }] }) });
    const pt = await pf.resolve('partial song');
    assert.strictEqual(pt.partial, true);
    const pv = await pf.preview('partial song');
    assert.ok(pv && path.basename(pv.file).startsWith('preview-par123.'), 'preview of a resolved partial track is its first chunk');
    assert.strictEqual(fs.statSync(pv.file).size, 1000);
    assert.strictEqual(pf.cachedFile(pt), undefined, 'a preview file is never mistaken for the full file');
    before = calls();
    const full = await pf.ensureFile(pt);
    assert.strictEqual(calls(), before + 1, 'partial track goes straight to the yt-dlp download');
    assert.strictEqual(fs.readFileSync(full, 'utf8'), 'data\n', 'full file came from yt-dlp, not the partial stream URL');
    assert.strictEqual(pf.cachedFile(pt), full);
    assert.ok(!fs.existsSync(pv.file), 'preview is deleted once the full file is downloaded');

    // Windows refuses to delete a file that mpv holds: the finished download still counts
    const lf = new Fetcher({ cacheDir: path.join(tmp, 'c5'), resolver: new Resolver({ full: [{ source: partialSrc, hedgeMs: 0 }] }) });
    const lt = await lf.resolve('partial song');
    assert.ok(await lf.preview('partial song'));
    const realRm = fs.rmSync;
    fs.rmSync = () => { throw Object.assign(new Error('locked'), { code: 'EBUSY' }); };
    try { assert.ok(fs.existsSync(await lf.ensureFile(lt)), 'a locked preview does not fail the download'); } finally { fs.rmSync = realRm; }
    const ytArgs = fs.readFileSync(countFile, 'utf8').trim().split('\n');
    assert.ok(ytArgs.every(l => l.startsWith('--encoding utf-8 ')), 'titles come back as UTF-8 on Windows');

    // exiting mid-download stops yt-dlp
    const hang = path.join(tmp, 'hang.js'), pidFile = path.join(tmp, 'pid'), quitter = path.join(tmp, 'quitter.ts');
    fs.writeFileSync(hang, `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`);
    fs.writeFileSync(quitter, `import fs from 'fs';
import { runYtDlp } from ${JSON.stringify(path.join(__dirname, '..', 'sources', 'ytdlp'))};
runYtDlp([]).catch(() => {});
setInterval(() => { if (fs.existsSync(${JSON.stringify(pidFile)}) && fs.readFileSync(${JSON.stringify(pidFile)}, 'utf8')) process.exit(0); }, 20);`);
    const quit = spawnSync(process.execPath, ['--import', 'tsx', quitter], { cwd: path.join(__dirname, '..'), env: { ...process.env, YTDLP_BIN: hang }, timeout: 20_000, encoding: 'utf8' });
    assert.strictEqual(quit.status, 0, quit.stderr);
    const orphan = Number(fs.readFileSync(pidFile, 'utf8'));
    const running = () => { try { process.kill(orphan, 0); return true; } catch { return false; } };
    for (let i = 0; i < 40 && running(); i++) await new Promise(r => setTimeout(r, 50));
    const leaked = running();
    if (leaked) process.kill(orphan, 'SIGKILL');
    assert.ok(!leaked, 'yt-dlp dies with the app');

    // a resolve slower than the old 600ms cap still yields a preview
    const slowSrc: Source = { name: 'partial', search: async (q) => { await new Promise(r => setTimeout(r, 900)); return partialSrc.search(q); } };
    const sf = new Fetcher({ cacheDir: path.join(tmp, 'c4'), resolver: new Resolver({ full: [{ source: slowSrc, hedgeMs: 0 }] }) });
    const resolving = sf.resolve('slow song');
    assert.ok(await sf.preview('slow song'), 'preview waits for a pending resolve');
    await resolving;

    // expired cache entry: the preview resolves a fresh URL
    const cacheFile = path.join(tmp, 'c4', 'search-cache.v4.json');
    const stored = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    stored['slow song'].at = 0;
    fs.writeFileSync(cacheFile, JSON.stringify(stored));
    fs.readdirSync(path.join(tmp, 'c4')).filter(n => n.startsWith('preview-')).forEach(n => fs.rmSync(path.join(tmp, 'c4', n)));
    const old = new Fetcher({ cacheDir: path.join(tmp, 'c4'), resolver: new Resolver({ full: [{ source: partialSrc, hedgeMs: 0 }] }) });
    assert.ok(await old.preview('slow song'), 'expired entry still gets a preview');

    // progressive playback must not start a second download of a file already being downloaded
    const busy = { ...pt, id: 'busy1', partial: false, streamUrl: process.env.FAKE_URL };
    const downloading = old.ensureFile(busy);
    assert.strictEqual(await old.progressiveFile(busy), undefined, 'no second download while one is in flight');
    await downloading;

    // re-picking a song while its preview downloads: both requests get the clip
    fs.readdirSync(path.join(tmp, 'c4')).filter(n => n.startsWith('preview-')).forEach(n => fs.rmSync(path.join(tmp, 'c4', n)));
    const both = await Promise.all([old.preview('slow song'), old.preview('slow song')]);
    assert.ok(both[0] && both[1], 'concurrent previews of one song share the download');

    // offline list: full files only, titles from the search cache, id when unknown
    const off = path.join(tmp, 'offline');
    fs.mkdirSync(path.join(off, 'x.ytdlp.part'), { recursive: true });
    for (const f of ['abc.m4a', 'zzz.mp3', 'preview-abc.m4a', 'y.part', '.DS_Store']) fs.writeFileSync(path.join(off, f), '');
    fs.writeFileSync(path.join(off, 'search-cache.v4.json'), JSON.stringify({ q: { track: { id: 'abc', title: 'A Song' }, at: 0 } }));
    assert.deepStrictEqual(mk(off).cachedTracks().map(t => t.title), ['A Song', 'zzz']);

    // failures reject
    process.env.YTDLP_BIN = '/nonexistent/yt-dlp';
    await assert.rejects(mk(path.join(tmp, 'c2')).resolve('nope'), /yt-dlp failed/);
    srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log('fetcher-check: offline OK');

    if (process.env.LIVE === '1') {
        // LIVE_BIN overrides the yt-dlp binary (default: pinned resources/ one)
        if (process.env.LIVE_BIN) process.env.YTDLP_BIN = process.env.LIVE_BIN; else delete process.env.YTDLP_BIN;
        const live = new Fetcher({ cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'fetcher-live-')) });
        const time = async <T>(l: string, fn: () => Promise<T>) => {
            const t = Date.now(); const r = await fn(); console.log(`${l}: ${Date.now() - t}ms`); return r;
        };
        const tr = await time('resolve cold', () => live.resolve('daft punk one more time'));
        console.log(tr.id, tr.title, tr.durationSec, tr.streamUrl ? 'stream url ok' : 'no stream url');
        await time('resolve cached', () => live.resolve('Daft Punk  one more time'));
        const p = await time('ensureFile', () => live.ensureFile(tr));
        console.log(p, fs.statSync(p).size, 'bytes');
        await time('ensureFile cached', () => live.ensureFile(tr));
    }
}
main().catch(e => { console.error(e); process.exit(1); });
