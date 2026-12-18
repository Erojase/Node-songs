import assert from 'assert';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Player, PlayerState } from '../player';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const root = path.resolve(__dirname, '..');
const ff = path.join(root, 'resources', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'player-check-'));
const wav = path.join(tmp, 'sine.wav');
const long = path.join(tmp, 'long.wav');
const player = new Player();
player.volume = 0;

const sigstop = process.env.SOUNDBOUND_SIGSTOP === '1' && process.platform !== 'win32';
const alive = (file: string) => { try { execFileSync('pgrep', ['-f', file]); return true; } catch { return false; } };
async function until(cond: () => boolean, what: string) {
    for (let i = 0; i < 30 && !cond(); i++) await sleep(50);
    assert.ok(cond(), what);
}
// default: paused = no ffplay process; SOUNDBOUND_SIGSTOP=1: process exists in state T
const isPaused = (file: string) => (sigstop ? stat(file).startsWith('T') : !alive(file));
const isRunning = (file: string) => alive(file) && (!sigstop || !stat(file).startsWith('T'));
const stat = (file: string) => {
    const pid = execFileSync('pgrep', ['-n', '-f', file]).toString().trim();
    return execFileSync('ps', ['-o', 'stat=', '-p', pid]).toString().trim();
};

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
    await until(() => isPaused(wav), 'ffplay should be paused (gone, or T with SOUNDBOUND_SIGSTOP=1)');
    const frozen = player.position;
    await sleep(700);
    assert.strictEqual(player.position, frozen, 'position drifted while paused');
    player.resume();
    await until(() => isRunning(wav), 'ffplay should be running');
    await sleep(700); // position starts counting after the ffplay startup lag
    assert.ok(player.position > frozen + 0.2, 'position should advance after resume');
    assert.strictEqual(finished, 0, 'onFinish fired on pause');
    for (let i = 0; i < 60 && player.state !== PlayerState.Idle; i++) await sleep(100);
    assert.strictEqual(player.state, PlayerState.Idle);
    await sleep(200);
    assert.strictEqual(finished, 1, 'onFinish should fire exactly once');

    // exact position over 3 pause/resume cycles
    player.play(long, () => {});
    const t0 = Date.now();
    for (let i = 0; i < 3; i++) {
        await sleep(300);
        player.pause();
        await sleep(200);
        player.resume();
    }
    await sleep(200);
    // wall time minus paused time, minus one startup lag for the initial play and one per resume
    const lag = sigstop ? 0.25 : Number(process.env.SOUNDBOUND_START_LAG ?? 0.25);
    const expect = (Date.now() - t0 - 600) / 1000 - (sigstop ? 1 : 4) * lag;
    assert.ok(Math.abs(player.position - expect) < 0.3, `position ${player.position} vs ${expect}`);

    // seek while paused stays paused
    player.pause();
    player.seek(5);
    assert.strictEqual(player.state, PlayerState.Paused);
    assert.ok(Math.abs(player.position - 5) < 0.01, 'seek updates position');
    await until(() => isPaused(long), 'seek while paused stays paused');
    player.seek(999);
    assert.ok(Math.abs(player.position - 10) < 0.2, 'seek clamps to duration');
    player.seek(8);
    player.resume();
    assert.strictEqual(player.state, PlayerState.Playing);
    assert.ok(player.position >= 8);

    let a = 0, b = 0;
    player.play(wav, () => a++);
    player.play(wav, () => b++);
    for (let i = 0; i < 60 && player.state !== PlayerState.Idle; i++) await sleep(100);
    await sleep(200);
    assert.strictEqual(a, 0, 'replaced song onFinish fired');
    assert.strictEqual(b, 1);
    console.log('player-check OK');
}

main().then(
    () => { player.pause(); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(0); },
    (e) => { console.error(e); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(1); },
);
