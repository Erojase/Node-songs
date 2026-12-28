import assert from 'assert';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Mpv, MpvOptions, mpvBin, mpvInstalled, mpvVolume } from '../mpv';
import { crossfade } from '../crossfade';
import { pids } from './procs';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const root = path.resolve(__dirname, '..');
const ff = path.join(root, 'resources', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mpv-check-'));
const wav = path.join(tmp, 'sine.wav');
const short = path.join(tmp, 'short.wav');
const alive = (file: string) => pids(file).length > 0;
const sockets = () => fs.readdirSync(os.tmpdir()).filter(f => f.startsWith(`sb-${process.pid}-`));

if (!fs.existsSync(ff) || !mpvInstalled()) {
    console.log('mpv-check: skipped (bundled ffmpeg or mpv is unavailable; run utils/resourceProvision.sh)');
    process.exit(0);
}

/** Resolves with the exit code, failing after 5s. */
function exit(source: string, opts: Partial<MpvOptions> = {}) {
    const m = new Mpv(source, { volume: 0, ...opts });
    const code = new Promise<number | null>((resolve, reject) => {
        const t = setTimeout(() => { m.kill(); reject(new Error(`no exit: ${source}`)); }, 5000);
        m.onExit = c => { clearTimeout(t); resolve(c); };
    });
    return { m, code };
}

async function main() {
    execFileSync(ff, ['-loglevel', 'quiet', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=5', wav]);
    execFileSync(ff, ['-loglevel', 'quiet', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', short]);

    assert.strictEqual(mpvVolume(100), 100);
    assert.ok(Math.abs(mpvVolume(12.5) - 50) < 1e-9);

    const m = new Mpv(wav, { volume: 0 });
    let exits = 0; m.onExit = () => exits++;
    m.seek(1); m.seek(3);                       // queued before connect: last wins
    assert.strictEqual(await m.ready, true);
    await sleep(300);
    // time-pos is pts minus buffered audio, so it starts slightly under the seek target
    assert.ok(m.position >= 2.7 && m.position < 3.8, `position ${m.position}`);
    assert.ok((await m.readPosition())! >= 2.7, 'mpv did not seek');
    m.setPaused(true);
    assert.strictEqual(m.paused, true);
    const frozen = m.position; await sleep(300);
    assert.strictEqual(m.position, frozen);
    m.seek(1);
    assert.strictEqual(m.position, 1);
    m.setPaused(false); await sleep(500);
    assert.ok(Math.abs((await m.readPosition())! - 1.5) < 0.4);
    m.setVolume(0); m.setSpeed(2); await sleep(300); // position jumps while mpv refills at the new speed
    const before = (await m.readPosition())!; await sleep(400);
    assert.ok((await m.readPosition())! - before > 0.6, 'speed');
    m.kill(); await sleep(300);
    assert.strictEqual(exits, 0, 'onExit after kill');
    assert.ok(!alive(wav), 'process left after kill');
    assert.strictEqual(await m.readPosition(), undefined);

    const p = new Mpv(wav, { volume: 0, start: 2, paused: true });
    assert.strictEqual(p.position, 2);
    await p.ready; await sleep(300);
    assert.strictEqual(p.paused, true);
    assert.strictEqual(p.position, 2);
    assert.ok(Math.abs((await p.readPosition())! - 2) < 0.1, 'start offset');
    p.kill();

    assert.strictEqual(await exit(short).code, 0, 'natural end');
    assert.strictEqual(await exit('-', { stdin: fs.createReadStream(short) }).code, 0, 'pipe');
    assert.notStrictEqual(await exit(path.join(tmp, 'missing.wav')).code, 0, 'missing file');

    const bin = process.env.MPV_BIN;
    process.env.MPV_BIN = '/nonexistent';
    assert.strictEqual(mpvBin(), '/nonexistent');
    const spawned = Date.now();
    const bad = exit(wav);
    assert.strictEqual(await bad.code, 1, 'spawn error');
    assert.strictEqual(await bad.m.ready, false);
    assert.ok(Date.now() - spawned < 1000, 'dead process waited for the connect deadline');

    // alive but never opens the socket: ready gives up, later reads must still resolve
    if (process.platform === 'win32') console.log('mpv-check: skipping hung-mpv and slow-crossfade cases on win32 (the fake mpv is a shell script)');
    else {
        const fake = path.join(tmp, 'fake-mpv');
        fs.writeFileSync(fake, '#!/bin/sh\nexec sleep 10\n', { mode: 0o755 });
        process.env.MPV_BIN = fake;
        process.env.MPV_CONNECT_MS = '500';
        const hung = new Mpv(wav, { volume: 0 });
        assert.strictEqual(await hung.ready, false);
        delete process.env.MPV_CONNECT_MS;
        const late = await Promise.race([hung.readPosition(), sleep(500).then(() => 'hung')]);
        hung.kill();
        assert.strictEqual(late, undefined, 'readPosition after ready false');

        // an incoming mpv that starts far behind is dropped, not sped up to catch the old one
        if (bin === undefined) delete process.env.MPV_BIN; else process.env.MPV_BIN = bin;
        const slow = path.join(tmp, 'slow-mpv');
        fs.writeFileSync(slow, `#!/bin/sh\nsleep 3\nexec '${mpvBin()}' "$@"\n`, { mode: 0o755 });
        const from = new Mpv(wav, { volume: 0 });
        await from.ready;
        process.env.MPV_BIN = slow;
        const late2 = crossfade(from, wav, 0);
        const result = await Promise.race([late2.done, sleep(4500).then(() => 'stuck')]);
        late2.cancel();
        from.kill();
        assert.strictEqual(result, false, 'late crossfade');
    }
    if (bin === undefined) delete process.env.MPV_BIN; else process.env.MPV_BIN = bin;

    await sleep(200);
    assert.deepStrictEqual(sockets(), [], 'socket files left');
    console.log('mpv-check OK');
}

main().catch(e => { console.error(e); process.exitCode = 1; })
    .finally(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
