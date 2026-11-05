import { ChildProcess, execFile, spawn, spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { appDir } from './paths';

export enum PlayerState {
    Idle = 0,
    Paused = 1,
    Playing = 2
}

const resourcesDir = path.join(appDir, 'resources');
const win = process.platform === 'win32';
const canStop = !win; // SIGSTOP/SIGCONT unavailable on Windows: pause falls back to kill+respawn

function bin(name: string): string {
    return path.join(resourcesDir, win && !name.endsWith('.exe') ? name + '.exe' : name);
}

function ytDlpName(): string {
    return process.platform === 'darwin' ? 'yt-dlp_macos' : win ? 'yt-dlp.exe' : 'yt-dlp_linux';
}

// SIGTERM stays pending on a stopped process, so always follow with SIGCONT.
function killProc(p: ChildProcess | undefined): void {
    if (!p) return;
    p.kill();
    if (canStop) p.kill('SIGCONT');
}

// Parse "Duration: hh:mm:ss.xx" from `ffmpeg -i` stderr (cheap, no ffprobe needed).
function probeDuration(file: string): number | undefined {
    const err = String(spawnSync(bin('ffmpeg'), ['-hide_banner', '-i', file]).stderr);
    const m = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(err);
    return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : undefined;
}

function run(file: string, args: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
        execFile(file, args, { maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
            if (err) reject(new Error(`${path.basename(file)} failed: ${String(stderr).trim() || err.message}`));
            else resolve(String(stdout));
        });
    });
}

export class Player {
    private readonly dir = path.join(appDir, 'temp');
    private readonly ytUrlPrefix = 'https://www.youtube.com/watch?v=';
    private readonly onChange: () => void;

    // ffplay's CLI only sets startup volume, so changes apply on the next launch/seek.
    public volume = 100;

    // While playing: position = basePos + (now - wallStart). Frozen at basePos while paused.
    private basePos = 0;
    private wallStart = 0;
    private durationSec: number | undefined = undefined;
    private proc: ChildProcess | undefined = undefined;
    private playerState = PlayerState.Idle;
    private currentSongPath = '';
    private finishCallback: () => void = () => {};
    private reqId = 0;

    public get state(): PlayerState {
        return this.playerState;
    }

    /** Seconds into the current song (frozen while paused, 0 when idle). */
    public get position(): number {
        if (this.playerState === PlayerState.Playing) return this.basePos + Date.now() / 1000 - this.wallStart;
        return this.playerState === PlayerState.Paused ? this.basePos : 0;
    }

    /** Length of the current song in seconds, when known. */
    public get duration(): number | undefined {
        return this.playerState === PlayerState.Idle ? undefined : this.durationSec;
    }

    /** Jump to an absolute position in seconds; keeps paused/playing state. */
    public seek(seconds: number): void {
        if (this.playerState === PlayerState.Idle) return;
        let t = Math.max(0, seconds);
        if (this.durationSec !== undefined) t = Math.min(t, this.durationSec);
        const paused = this.playerState === PlayerState.Paused;
        if (paused && !canStop) { this.basePos = t; this.onChange(); return; } // Windows: resume() spawns at basePos
        this.launch(t, paused);
    }

    constructor(opts?: { onChange?: () => void }) {
        this.onChange = opts?.onChange ?? (() => {});
        fs.mkdirSync(this.dir, { recursive: true });
        this.pruneCache(30);
        process.on('exit', () => killProc(this.proc));
    }

    // Drop cached wavs not touched for `days` days (temp/ otherwise grows forever).
    private pruneCache(days: number): void {
        const cutoff = Date.now() - days * 86_400_000;
        for (const f of fs.readdirSync(this.dir)) {
            const p = path.join(this.dir, f);
            if (f.endsWith('.wav') && fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p);
        }
    }

    public async searchId(keyword: string): Promise<string> {
        const out = await run(bin(ytDlpName()), [`ytsearch:${keyword}`, '--skip-download', '--get-id']);
        const id = out.trim().split('\n')[0].trim();
        if (!id) throw new Error(`No results for "${keyword}"`);
        return id;
    }

    public async searchUrl(keyword: string): Promise<string> {
        return this.ytUrlPrefix + (await this.searchId(keyword));
    }

    public async searchAndPlay(keyword: string, onFinish: () => void): Promise<void> {
        const req = ++this.reqId;
        const id = await this.searchId(keyword);
        if (req !== this.reqId) return;
        await this.fetchAndPlay(id, onFinish, req);
    }

    public async playId(id: string, onFinish: () => void): Promise<void> {
        await this.fetchAndPlay(id, onFinish, ++this.reqId);
    }

    private async fetchAndPlay(id: string, onFinish: () => void, req: number): Promise<void> {
        const wav = path.join(this.dir, id + '.wav');
        if (!fs.existsSync(wav)) {
            await run(bin(ytDlpName()), [
                '-x', '--audio-format', 'wav',
                '--ffmpeg-location', resourcesDir,
                '--no-playlist',
                '-o', path.join(this.dir, id + '.%(ext)s'),
                this.ytUrlPrefix + id,
            ]);
            if (req !== this.reqId) return;
            if (!fs.existsSync(wav)) throw new Error(`Download finished but ${wav} is missing`);
        }
        this.play(wav, onFinish);
    }

    /** `source` is a local path or an http(s) URL (ffplay has no reconnect option, so streams don't auto-reconnect). */
    public play(source: string, onFinish: () => void, opts?: { startAt?: number; durationSec?: number }): void {
        this.reqId++; // invalidate any in-flight searchAndPlay
        this.currentSongPath = source;
        this.finishCallback = onFinish;
        this.durationSec = opts?.durationSec ?? (/^https?:\/\//i.test(source) ? undefined : probeDuration(source));
        this.launch(Math.max(0, opts?.startAt ?? 0), false);
    }

    public play_pause(): void {
        if (this.playerState === PlayerState.Playing) this.pause();
        else if (this.playerState === PlayerState.Paused) this.resume();
    }

    public pause(): void {
        if (this.playerState !== PlayerState.Playing) return;
        this.basePos = this.position;
        if (canStop && this.proc) this.proc.kill('SIGSTOP');
        else this.stopProc(); // Windows: kill, resume respawns at basePos
        this.setState(PlayerState.Paused);
    }

    public resume(): void {
        if (this.playerState !== PlayerState.Paused) return;
        if (canStop && this.proc) {
            this.wallStart = Date.now() / 1000;
            this.proc.kill('SIGCONT');
            this.setState(PlayerState.Playing);
        } else this.launch(this.basePos, false);
    }

    // Kill silently: detaching this.proc first makes the exit handler ignore it.
    private stopProc(): void {
        const p = this.proc;
        this.proc = undefined;
        killProc(p);
    }

    private launch(offsetSeconds: number, startPaused: boolean): void {
        this.stopProc();
        const p = spawn(bin('ffplay'), [
            '-loglevel', 'quiet',
            '-nodisp', '-autoexit',
            '-volume', `${this.volume}`,
            '-ss', `${offsetSeconds}`,
            '-i', this.currentSongPath,
        ], { stdio: 'ignore' });
        this.proc = p;
        this.basePos = offsetSeconds;
        this.wallStart = Date.now() / 1000;
        const done = () => {
            if (this.proc !== p) return;
            this.proc = undefined;
            this.setState(PlayerState.Idle);
            this.finishCallback();
        };
        p.on('exit', done);
        p.on('error', done);
        if (startPaused && canStop) p.kill('SIGSTOP');
        this.setState(startPaused ? PlayerState.Paused : PlayerState.Playing);
    }

    private setState(s: PlayerState): void {
        this.playerState = s;
        this.onChange();
    }
}
