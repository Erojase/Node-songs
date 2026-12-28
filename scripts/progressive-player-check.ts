import assert from 'assert';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { PassThrough } from 'stream';
import { ProgressiveFile, Track } from '../fetcher';
import { FetcherLike, Player, PlayerState } from '../player';
import { killAll, pids } from './procs';
import { mpvInstalled } from '../mpv';

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'progressive-player-check-'));
const ffmpeg = path.join(path.resolve(__dirname, '..'), 'resources', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
if (!fs.existsSync(ffmpeg) || !mpvInstalled()) {
    console.log('progressive-player-check: skipped (bundled ffmpeg or mpv is unavailable; run utils/resourceProvision.sh)');
    process.exit(0);
}

function makeAudio(): string {
    const file = path.join(tmp, 'fallback.wav');
    execFileSync(ffmpeg, ['-loglevel', 'quiet', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=12', file]);
    return file;
}

const alive = (pattern: string | RegExp) => pids(pattern).length > 0;

async function until(check: () => boolean, message: string, tries = 160): Promise<void> {
    for (let i = 0; i < tries && !check(); i++) await sleep(50);
    assert.ok(check(), message);
}

// a paused player keeps its process, so each case removes its own
async function kill(file: string) {
    killAll(file);
    await until(() => !alive(file), `${file} should be gone`);
}

function fake(): FetcherLike & { release(file: string): void; breakPipe(): void; feed(file: string): void; complete(file: string): void; get ensureCalls(): number } {
    let release!: (file: string) => void;
    let failComplete!: (e: Error) => void;
    let complete!: (file: string) => void;
    let ensureCalls = 0;
    const track: Track = { id: 'pipe', title: 'Pipe song', durationSec: 12, streamUrl: 'https://fixture/audio' };
    const input = new PassThrough();
    input.on('error', () => {});
    const progressive: ProgressiveFile = { input, complete: new Promise<string>((resolve, reject) => { complete = resolve; failComplete = reject; }), cancel() {} };
    return {
        release: file => release(file),
        breakPipe: () => { const e = new Error('network'); input.destroy(e); failComplete(e); },
        feed: file => { input.end(fs.readFileSync(file)); },
        complete: file => complete(file),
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
            await kill(audio);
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
            await kill(audio);
        }

        // A broken pipe never reaches mpv as an end of file: its process must go, then the local file takes over.
        {
            const f = fake();
            const p = new Player({ fetcher: f, previewDelayMs: 100 });
            let finished = 0;
            p.volume = 0;
            await p.playQuery({ keyword: 'broken pipe' }, () => finished++);
            const pipe = new RegExp(`input-ipc-server=.*sb-${process.pid}-`);
            await until(() => alive(pipe), 'pipe playback starts');
            f.breakPipe();
            await until(() => !alive(pipe), 'broken pipe kills mpv');
            assert.strictEqual(p.state, PlayerState.Playing);
            assert.strictEqual(f.ensureCalls, 1, 'broken pipe starts file recovery');
            f.release(audio);
            await until(() => alive(audio), 'recovery launches the local file');
            assert.strictEqual(finished, 0);
            p.pause();
            await kill(audio);
        }

        // The download completes while the pipe sounds: crossfade to the local file.
        {
            const f = fake();
            const p = new Player({ fetcher: f, previewDelayMs: 100 });
            let finished = 0;
            p.volume = 0;
            await p.playQuery({ keyword: 'complete case' }, () => finished++);
            f.feed(audio);
            await until(() => p.position > 0.2, 'pipe sounds');
            f.complete(audio);
            const pipe = new RegExp(`sb-${process.pid}-.* -$`);
            await until(() => alive(pipe) && alive(audio), 'pipe and local file overlap');
            await until(() => !alive(pipe), 'pipe is replaced');
            assert.ok(alive(audio) && p.position > 1, `local file plays on, at ${p.position}`);
            await until(() => p.state === PlayerState.Idle, 'local file ends', 300);
            assert.strictEqual(finished, 1);
        }
    } finally {
        if (previous === undefined) delete process.env.SOUNDBOUND_PROGRESSIVE;
        else process.env.SOUNDBOUND_PROGRESSIVE = previous;
        fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
    console.log('progressive-player-check OK');
}

main().catch(e => { console.error(e); process.exit(1); });
