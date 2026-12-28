import assert from 'assert';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Player, PlayerState } from '../player';
import { mpvInstalled } from '../mpv';
import { pids } from './procs';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const root = path.resolve(__dirname, '..');
const ff = path.join(root, 'resources', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'player-check-'));
const wav = path.join(tmp, 'sine.wav');
const long = path.join(tmp, 'long.wav');
const player = new Player();
player.volume = 0;

if (!fs.existsSync(ff) || !mpvInstalled()) {
    console.log('player-check: skipped (bundled ffmpeg or mpv is unavailable; run utils/resourceProvision.sh)');
    process.exit(0);
}

const alive = (file: string) => pids(file).length > 0;
async function until(cond: () => boolean, what: string) {
    for (let i = 0; i < 30 && !cond(); i++) await sleep(50);
    assert.ok(cond(), what);
}
const pid = (file: string) => pids(file).join();

async function main() {
    execFileSync(ff, ['-loglevel', 'quiet', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', wav]);
    execFileSync(ff, ['-loglevel', 'quiet', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=10', long]);

    let finished = 0;
    player.play(wav, () => finished++);
    assert.strictEqual(player.state, PlayerState.Playing);
    assert.ok(Math.abs((player.duration ?? 0) - 3) < 0.1, 'duration probe');
    await sleep(700);
    player.pause();
    assert.strictEqual(player.state, PlayerState.Paused);
    assert.ok(alive(wav), 'pause keeps the process');
    const frozen = player.position;
    await sleep(700);
    assert.strictEqual(player.position, frozen, 'position drifted while paused');
    player.resume();
    await sleep(700);
    assert.ok(player.position > frozen + 0.2, 'position should advance after resume');
    assert.strictEqual(finished, 0, 'onFinish fired on pause');
    for (let i = 0; i < 60 && player.state !== PlayerState.Idle; i++) await sleep(100);
    assert.strictEqual(player.state, PlayerState.Idle);
    await sleep(200);
    assert.strictEqual(finished, 1, 'onFinish should fire exactly once');

    // exact position over 3 pause/resume cycles
    player.play(long, () => {});
    await sleep(1200); // mpv takes ~0.6s to become audible; measure from steady playback
    const p0 = player.position;
    const t0 = Date.now();
    for (let i = 0; i < 3; i++) {
        await sleep(300);
        player.pause();
        await sleep(200);
        player.resume();
    }
    await sleep(200);
    const expect = p0 + (Date.now() - t0 - 600) / 1000;
    assert.ok(p0 > 0 && Math.abs(player.position - expect) < 0.2, `position ${player.position} vs ${expect}`);

    // live volume does not respawn
    const before = pid(long);
    player.volume = 0;
    assert.strictEqual(pid(long), before, 'volume change respawned the player');

    // seek while paused stays paused
    player.pause();
    player.seek(5);
    assert.strictEqual(player.state, PlayerState.Paused);
    assert.ok(Math.abs(player.position - 5) < 0.01, 'seek updates position');
    player.seek(999);
    assert.ok(Math.abs(player.position - 10) < 0.21, 'seek clamps to duration');
    player.seek(8);
    player.resume();
    assert.strictEqual(player.state, PlayerState.Playing);
    assert.ok(player.position >= 8);
    assert.strictEqual(pid(long), before, 'pause, seek and resume keep the process');

    // paused seek past the end
    let early = 0;
    player.play(long, () => early++);
    await sleep(300);
    player.pause();
    player.seek(999);
    await sleep(600);
    assert.strictEqual(player.state, PlayerState.Paused);
    assert.strictEqual(early, 0);

    // metadata longer than the file: a paused seek past the real end still finishes only after resume
    player.play(long, () => early++, { durationSec: 60 });
    await sleep(300);
    player.pause();
    player.seek(40);
    await sleep(600);
    assert.strictEqual(player.state, PlayerState.Paused);
    assert.strictEqual(early, 0, 'onFinish fired while paused');
    player.resume();
    await until(() => player.state === PlayerState.Idle, 'resume past the end finishes');
    assert.strictEqual(early, 1);

    let a = 0, b = 0;
    player.play(wav, () => a++);
    player.play(wav, () => b++);
    for (let i = 0; i < 60 && player.state !== PlayerState.Idle; i++) await sleep(100);
    await sleep(200);
    assert.strictEqual(a, 0, 'replaced song onFinish fired');
    assert.strictEqual(b, 1);

    // failed launches finish once: unplayable file, missing binary, mpv that never opens its socket
    const bad = path.join(tmp, 'bad.wav');
    fs.writeFileSync(bad, 'not audio');
    const win = process.platform === 'win32';
    if (win) console.log('player-check: skipping the hung-mpv launch on win32 (the fake mpv is a shell script)');
    const hang = path.join(tmp, 'hang.sh');
    fs.writeFileSync(hang, '#!/bin/sh\nwhile :; do sleep 0.1; done\n', { mode: 0o755 });
    const realBin = process.env.MPV_BIN;
    for (const [file, mpv] of [[bad, realBin], [wav, path.join(tmp, 'missing')], ...(win ? [] : [[wav, hang]])]) {
        if (mpv === undefined) delete process.env.MPV_BIN; else process.env.MPV_BIN = mpv;
        if (mpv === hang) process.env.MPV_CONNECT_MS = '500';
        let failed = 0;
        player.play(file!, () => failed++, { durationSec: 3 });
        for (let i = 0; i < 60 && !failed; i++) await sleep(50);
        await sleep(200);
        assert.strictEqual(failed, 1, `failed launch of ${file} with ${mpv}`);
        assert.strictEqual(player.state, PlayerState.Idle);
        assert.ok(!alive(file!), 'failed launch left a process');
    }
    delete process.env.MPV_CONNECT_MS;
    if (realBin === undefined) delete process.env.MPV_BIN; else process.env.MPV_BIN = realBin;
    console.log('player-check OK');
}

main().then(
    () => { player.pause(); fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); process.exit(0); },
    (e) => { console.error(e); fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); process.exit(1); },
);
