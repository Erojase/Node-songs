import assert from 'assert';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { FetcherLike, Player, PlayerState } from '../player';
import { Track } from '../fetcher';
import { dataDir } from '../paths';
import { mpvInstalled } from '../mpv';
import { killAll, pids } from './procs';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const ff = path.join(path.resolve(__dirname, '..'), 'resources', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
if (!fs.existsSync(ff) || !mpvInstalled()) {
    console.log('preview-check: skipped (bundled ffmpeg or mpv is unavailable; run utils/resourceProvision.sh)');
    process.exit(0);
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-check-'));
const sine = (name: string, sec: number) => {
    const f = path.join(tmp, name);
    execFileSync(ff, ['-loglevel', 'quiet', '-f', 'lavfi', '-i', `sine=frequency=440:duration=${sec}`, f]);
    return f;
};
const age = (file: string) => fs.utimesSync(file, new Date(0), new Date(0));
const recent = (file: string) => Date.now() - fs.statSync(file).mtimeMs < 60_000;
const alive = (file: string) => pids(file).length > 0;
const pid = (file: string) => pids(file).join();
const count = () => pids(tmp).length;
async function until(cond: () => boolean, what: string, ms = 8000) {
    for (let i = 0; i < ms / 50 && !cond(); i++) await sleep(50);
    assert.ok(cond(), what);
}
// a paused player keeps its process, so each case removes its own
async function kill(file: string) {
    killAll(file);
    await until(() => !alive(file), `${file} should be gone`);
}
const unhandled: unknown[] = [];
process.on('unhandledRejection', e => unhandled.push(e));

// Fake fetcher: the test decides when/if the full file arrives (release) and what preview returns.
function fake(pv: string | undefined | 'none') {
    const f = {
        previewCalls: 0,
        release: (_: string | Error) => {},
        resolve: async (q: string): Promise<Track> => ({ id: q, title: q, webUrl: q, durationSec: 10 }),
        cachedFile: () => undefined,
        ensureFile: () => new Promise<string>((res, rej) => { f.release = r => (r instanceof Error ? rej(r) : res(r)); }),
        prefetch: () => {},
        preview: pv === 'none' ? undefined : async (q: string) => {
            f.previewCalls++;
            return pv ? { track: { id: q, title: q, webUrl: q }, file: pv } : undefined;
        },
    };
    return f satisfies FetcherLike;
}
const errors: string[] = [];
const mk = (f: FetcherLike) => { const p = new Player({ fetcher: f, previewDelayMs: 150, onError: m => errors.push(m) }); p.volume = 0; return p; };

async function main() {
    // the saved volume is applied at startup; a bad hand edit is clamped or ignored
    for (const [saved, want] of [[35, 35], [250, 100], [-5, 0], ['loud', 100]] as const) {
        const settings: any = { get: (k: string) => (k === 'volume' ? saved : 0) };
        assert.strictEqual(new Player({ fetcher: fake('none'), settings }).volume, want, `saved volume ${saved}`);
    }

    const clip3 = sine('clip3.wav', 3), clip8 = sine('clip8.wav', 8), full10 = sine('full10.wav', 10), full5 = sine('full5.wav', 5), full2 = sine('full2.wav', 2);
    const idle = (p: Player) => until(() => p.state === PlayerState.Idle, 'should go idle', 15000);

    // (a) full before delay: preview never called
    {
        const f = fake(clip3);
        const p = mk(f);
        const pr = p.playQuery({ keyword: 'a' }, () => {});
        age(full5);
        await sleep(30); f.release(full5); await pr;
        assert.ok(recent(full5), 'playing a file updates its mtime');
        assert.strictEqual(f.previewCalls, 0);
        assert.ok(alive(full5) && !alive(clip3));
        p.pause();
        await kill(full5);
    }
    // (b) slow full: preview, then seamless swap, one onFinish at end of the FULL file
    {
        const f = fake(clip3); let fin = 0;
        const p = mk(f);
        await p.playQuery({ keyword: 'b' }, () => fin++);
        assert.ok(alive(clip3), 'preview should play');
        await sleep(600);
        const before = p.position;
        age(full5);
        const t0 = Date.now(); f.release(full5);
        await until(() => alive(full5) && !alive(clip3), 'full should replace the preview');
        assert.ok(recent(full5), 'swapping to the full file updates its mtime');
        console.log(`handover ~${Date.now() - t0}ms (release -> new mpv visible)`);
        assert.ok(p.position >= before - 0.3, `position jumped back ${before} -> ${p.position}`);
        assert.strictEqual(p.duration, 10);
        assert.strictEqual(fin, 0);
        await idle(p); await sleep(200);
        assert.strictEqual(fin, 1);
    }
    // (c) paused during preview stays paused after swap
    {
        const f = fake(clip3);
        const p = mk(f);
        await p.playQuery({ keyword: 'c' }, () => {});
        await sleep(400); p.pause();
        const frozen = p.position;
        f.release(full5); await sleep(400);
        assert.strictEqual(p.state, PlayerState.Paused);
        assert.ok(alive(full5) && !alive(clip3), 'the paused full file replaces the preview');
        assert.ok(Math.abs(p.position - frozen) < 0.01);
        p.resume();
        await until(() => alive(full5), 'resume plays full');
        await until(() => p.position > frozen + 0.2, 'position advances after resume');
        p.pause();
        await kill(full5);
    }
    // (d) preview ends before full is ready
    {
        const f = fake(clip3); let fin = 0;
        const p = mk(f);
        await p.playQuery({ keyword: 'd' }, () => fin++);
        await until(() => !alive(clip3), 'clip should end', 6000);
        await sleep(300);
        assert.strictEqual(fin, 0);
        assert.strictEqual(p.state, PlayerState.Playing);
        const frozen = p.position;
        assert.ok(frozen > 2.5 && frozen < 3.4, `clip end position ${frozen}`);
        await sleep(300);
        assert.ok(Math.abs(p.position - frozen) < 0.01, 'position frozen while loading');
        f.release(full10);
        await until(() => alive(full10), 'full should start');
        assert.ok(p.position >= 0 && p.position < 0.8, `full should restart from 0, got ${p.position}`);
        p.pause();
        await kill(full10);
    }
    // (e) full rejects during preview: onFinish once after preview ends
    {
        const f = fake(clip3); let fin = 0;
        const p = mk(f);
        await p.playQuery({ keyword: 'e' }, () => fin++);
        await sleep(200); f.release(new Error('boom'));
        await sleep(300);
        assert.ok(alive(clip3) && fin === 0, 'preview keeps playing');
        assert.deepStrictEqual(errors, []);
        await idle(p); await sleep(300);
        assert.strictEqual(fin, 1);
        assert.deepStrictEqual(errors, ['Could not finish "e" (boom)']);
        // rejection while waiting after the clip ended
        const f2 = fake(clip3); let fin2 = 0;
        const p2 = mk(f2);
        await p2.playQuery({ keyword: 'e2' }, () => fin2++);
        await until(() => !alive(clip3), 'clip ends', 6000); await sleep(200);
        f2.release(new Error('boom'));
        await sleep(200);
        assert.strictEqual(fin2, 1);
        assert.strictEqual(p2.state, PlayerState.Idle);
        assert.strictEqual(errors.length, 2);
    }
    // (n) a newer request that fails leaves the preview alone: it still gets its full file and its onFinish
    {
        const f = fake(clip3); let fin = 0;
        const p = mk(f);
        await p.playQuery({ keyword: 'n' }, () => fin++);
        const release = f.release;
        const resolve = f.resolve;
        f.resolve = async () => { throw new Error('no results'); };
        await assert.rejects(p.playQuery({ keyword: 'n2' }, () => assert.fail('never started')), /no results/);
        f.resolve = resolve;
        release(full5);
        await until(() => alive(full5) && !alive(clip3), 'full should replace the preview');
        await idle(p); await sleep(200);
        assert.strictEqual(fin, 1);
        assert.strictEqual(errors.length, 2);
    }
    // (f) replaced during preview: old swap and old onFinish never happen
    {
        const f = fake(clip3); let fin = 0, fin2 = 0;
        const p = mk(f);
        await p.playQuery({ keyword: 'f' }, () => fin++);
        p.play(full2, () => fin2++);
        f.release(full5); await sleep(400);
        assert.ok(!alive(full5) && alive(full2), 'old swap must not happen');
        await idle(p); await sleep(300);
        assert.strictEqual(fin, 0);
        assert.strictEqual(fin2, 1);
    }
    // (g) preview undefined / absent: waits for full
    for (const pv of [undefined, 'none'] as const) {
        const f = fake(pv); let fin = 0;
        const p = mk(f);
        const pr = p.playQuery({ keyword: 'g' }, () => fin++);
        await sleep(400);
        assert.strictEqual(p.state, PlayerState.Idle);
        f.release(full2); await pr;
        assert.ok(alive(full2));
        await idle(p); await sleep(200);
        assert.strictEqual(fin, 1);
    }
    // (m) a preview that never settles does not hold back a ready full file
    {
        const f = fake(undefined);
        f.preview = () => new Promise(() => {});
        const p = mk(f);
        const pr = p.playQuery({ keyword: 'm' }, () => {});
        await sleep(300); f.release(full2);
        await until(() => alive(full2), 'full starts although the preview hangs', 2000);
        await pr;
        p.pause();
        await kill(full2);
    }
    // full fails before any preview: playQuery rejects
    {
        const f = fake(undefined);
        const p = mk(f);
        const pr = p.playQuery({ keyword: 'h' }, () => {});
        await sleep(300); f.release(new Error('x'));
        await assert.rejects(pr);
    }
    await until(() => count() === 0, 'earlier cases left no process');
    // a preview that is sounding, for the crossfade cases
    const sounding = async (name: string, at: number, onFinish: () => void, clip = clip3) => {
        const f = fake(clip);
        const p = mk(f);
        await p.playQuery({ keyword: name }, onFinish);
        await until(() => p.position >= at, 'preview should sound');
        return { f, p };
    };
    // (i) crossfade overlaps, then leaves one process; one onFinish
    // clip8 outlasts the swap (~2.5s), so the same incoming process must survive (a relaunch means it failed)
    {
        let fin = 0;
        const { f, p } = await sounding('i', 0.2, () => fin++, clip8);
        f.release(full5);
        await until(() => alive(clip8) && alive(full5), 'overlap');
        const incoming = pid(full5);
        await until(() => !alive(clip8), 'old gone');
        assert.strictEqual(count(), 1);
        assert.strictEqual(pid(full5), incoming);
        await idle(p); await sleep(200);
        assert.strictEqual(fin, 1);
    }
    // (j) interrupted mid-crossfade: one process survives, no onFinish
    for (const how of ['pause', 'seek', 'play'] as const) {
        let fin = 0;
        const { f, p } = await sounding('j', 0.2, () => fin++);
        f.release(full5);
        await sleep(300);
        assert.ok(alive(clip3) && alive(full5), `overlap before ${how}`);
        const before = p.position;
        if (how === 'pause') p.pause();
        else if (how === 'seek') p.seek(2);
        else p.play(full2, () => {});
        const survivor = how === 'play' ? full2 : full5;
        await until(() => count() === 1 && alive(survivor), `${how} leaves one process`, 500);
        assert.strictEqual(fin, 0);
        assert.strictEqual(p.state, how === 'pause' ? PlayerState.Paused : PlayerState.Playing);
        if (how === 'pause') assert.ok(Math.abs(p.position - before) < 0.1, `paused at ${p.position}, was ${before}`);
        if (how === 'seek') assert.ok(p.position >= 2, `seek landed at ${p.position}`);
        await sleep(1500); // the cancelled crossfade must stay cancelled
        assert.ok(count() === 1 && alive(survivor), `${how} still has one process`);
        p.pause();
        await kill(survivor);
    }
    // (k) the clip ends mid-swap
    {
        let fin = 0;
        const { f, p } = await sounding('k', 2.5, () => fin++);
        f.release(full10);
        await until(() => !alive(clip3), 'clip ends');
        await until(() => count() === 1 && alive(full10), 'full takes over');
        await until(() => p.position > 3.2, 'full plays on');
        assert.strictEqual(fin, 0);
        assert.strictEqual(p.state, PlayerState.Playing);
        p.pause();
        await kill(full10);
    }
    // (l) a volume change does not cancel the crossfade
    {
        let fin = 0;
        const { f, p } = await sounding('l', 0.2, () => fin++, clip8);
        f.release(full5);
        await until(() => alive(clip8) && alive(full5), 'overlap');
        const incoming = pid(full5);
        p.volume = 0;
        await sleep(300);
        assert.ok(alive(clip8) && alive(full5), 'volume change keeps the overlap');
        await until(() => !alive(clip8), 'old gone');
        assert.strictEqual(count(), 1);
        assert.strictEqual(pid(full5), incoming);
        await idle(p); await sleep(200);
        assert.strictEqual(fin, 1);
    }
    await sleep(100);
    assert.deepStrictEqual(unhandled, [], 'unhandled rejection');
    console.log('preview-check OK');
}

// a failed crossfade only says why in the playback log
process.on('exit', code => {
    const file = path.join(dataDir, 'temp', 'playback.log');
    if (code && fs.existsSync(file)) console.log(fs.readFileSync(file, 'utf8').split('\n').slice(-30).join('\n'));
});

main().then(
    () => { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); process.exit(0); },
    (e) => { console.error(e); fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); process.exit(1); },
);
