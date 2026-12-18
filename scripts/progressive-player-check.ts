import assert from 'assert';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { PassThrough } from 'stream';
import { ProgressiveFile, Track } from '../fetcher';
import { FetcherLike, Player, PlayerState } from '../player';

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'progressive-player-check-'));
const ffmpeg = path.join(path.resolve(__dirname, '..'), 'resources', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');

function makeAudio(): string {
    const file = path.join(tmp, 'fallback.wav');
    execFileSync(ffmpeg, ['-loglevel', 'quiet', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=12', file]);
    return file;
}

function alive(file: string): boolean {
    try { execFileSync('pgrep', ['-f', file], { stdio: 'ignore' }); return true; }
    catch { return false; }
}

async function until(check: () => boolean, message: string): Promise<void> {
    for (let i = 0; i < 160 && !check(); i++) await sleep(50);
    assert.ok(check(), message);
}

function fake(): FetcherLike & { release(file: string): void; get ensureCalls(): number } {
    let release!: (file: string) => void;
    let ensureCalls = 0;
    const track: Track = { id: 'pipe', title: 'Pipe song', durationSec: 12, streamUrl: 'https://fixture/audio' };
    const input = new PassThrough();
    input.on('error', () => {});
    const progressive: ProgressiveFile = { input, complete: new Promise<string>(() => {}), cancel() {} };
    return {
        release: file => release(file),
        get ensureCalls() { return ensureCalls; },
        resolve: async () => track,
        cachedFile: () => undefined,
        ensureFile: () => {
            ensureCalls++;
            return new Promise<string>(resolve => { release = resolve; });
        },
        prefetch: () => {},
        progressiveFile: async () => progressive,
    };
}

async function main() {
    const previous = process.env.SOUNDBOUND_PROGRESSIVE;
    process.env.SOUNDBOUND_PROGRESSIVE = '1';
    try {
        const audio = makeAudio();
        // Pausing aborts the pipe and starts fallback immediately. Resuming before it lands must launch it later.
        {
            const f = fake();
            const p = new Player({ fetcher: f, previewDelayMs: 100 });
            p.volume = 0;
            await p.playQuery({ keyword: 'pause case' }, () => {});
            assert.strictEqual(p.state, PlayerState.Playing);
            p.pause();
            assert.strictEqual(p.state, PlayerState.Paused);
            assert.strictEqual(f.ensureCalls, 1, 'pause starts file recovery');
            p.resume();
            assert.strictEqual(p.state, PlayerState.Playing);
            f.release(audio);
            await until(() => alive(audio), 'resume during recovery launches the local file');
            p.pause();
        }

        // Seeking keeps playback active and restarts the local file at the requested position.
        {
            const f = fake();
            const p = new Player({ fetcher: f, previewDelayMs: 100 });
            p.volume = 0;
            await p.playQuery({ keyword: 'seek case' }, () => {});
            await sleep(250);
            p.seek(3);
            assert.strictEqual(p.state, PlayerState.Playing);
            assert.strictEqual(f.ensureCalls, 1, 'seek starts file recovery');
            f.release(audio);
            await until(() => alive(audio) && p.position >= 3, 'seek recovery launches at the requested position');
            assert.ok(p.position < 3.8, `seek position overshot: ${p.position}`);
            p.pause();
        }
    } finally {
        if (previous === undefined) delete process.env.SOUNDBOUND_PROGRESSIVE;
        else process.env.SOUNDBOUND_PROGRESSIVE = previous;
        fs.rmSync(tmp, { recursive: true, force: true });
    }
    console.log('progressive-player-check OK');
}

main().catch(e => { console.error(e); process.exitCode = 1; });
