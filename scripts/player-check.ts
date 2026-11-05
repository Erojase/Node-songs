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
const player = new Player();
player.volume = 0;

async function main() {
    execFileSync(ff, ['-loglevel', 'quiet', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', wav]);

    let finished = 0;
    player.play(wav, () => finished++);
    assert.strictEqual(player.state, PlayerState.Playing);
    await sleep(700);
    player.pause();
    assert.strictEqual(player.state, PlayerState.Paused);
    await sleep(500);
    assert.strictEqual(finished, 0, 'onFinish fired on pause');
    player.resume();
    assert.strictEqual(player.state, PlayerState.Playing);
    for (let i = 0; i < 60 && player.state !== PlayerState.Idle; i++) await sleep(100);
    assert.strictEqual(player.state, PlayerState.Idle);
    await sleep(200);
    assert.strictEqual(finished, 1, 'onFinish should fire exactly once');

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
