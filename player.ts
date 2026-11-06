import { ChildProcess, spawn, spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { appDir } from './paths';
import { Fetcher, Track } from './fetcher';

export enum PlayerState {
    Idle = 0,
    Paused = 1,
    Playing = 2
}

const resourcesDir = path.join(appDir, 'resources');
const win = process.platform === 'win32';
// Pause kills ffplay and resume respawns it at the saved position. SIGSTOP is instant but on macOS the audio
// device keeps replaying its last buffer (the last ~second repeats 2-3x) until the stalled stream is cut.
// SOUNDBOUND_SIGSTOP=1 opts back in (not on Windows, which has no SIGSTOP).
const canStop = !win && process.env.SOUNDBOUND_SIGSTOP === '1';

function bin(name: string): string {
    return path.join(resourcesDir, win && !name.endsWith('.exe') ? name + '.exe' : name);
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

export class Player {
    private readonly dir = path.join(appDir, 'temp');
    private readonly ytUrlPrefix = 'https://www.youtube.com/watch?v=';
    private readonly onChange: () => void;
    private readonly fetcher = new Fetcher();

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

    // Drop cached audio not touched for `days` days (temp/ otherwise grows forever).
    private pruneCache(days: number): void {
        const cutoff = Date.now() - days * 86_400_000;
        for (const dir of [this.dir, path.join(this.dir, 'audio')]) {
            if (!fs.existsSync(dir)) continue;
            for (const f of fs.readdirSync(dir)) {
                const p = path.join(dir, f);
                if (/\.(wav|m4a|webm|opus|mp4)$/.test(f) && fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p);
            }
        }
    }

    public async searchId(keyword: string): Promise<string> {
        return (await this.fetcher.resolve(keyword)).id;
    }

    public async searchUrl(keyword: string): Promise<string> {
        return (await this.fetcher.resolve(keyword)).webUrl;
    }

    public async searchAndPlay(keyword: string, onFinish: () => void): Promise<void> {
        const req = ++this.reqId;
        const track = await this.fetcher.resolve(keyword);
        if (req !== this.reqId) return;
        await this.playTrack(track, onFinish, req);
    }

    public async playId(id: string, onFinish: () => void): Promise<void> {
        await this.playTrack({ id, title: id, webUrl: this.ytUrlPrefix + id }, onFinish, ++this.reqId);
    }

    /** Resolve and download a song without playing it (queue look-ahead). `keyword` may be a search or a watch URL. */
    public async prepare(item: { keyword?: string; id?: string }): Promise<Track> {
        const track = await this.fetcher.resolve(item.id ? this.ytUrlPrefix + item.id : item.keyword ?? '');
        await (this.fetcher.cachedFile(track) ?? this.fetcher.ensureFile(track));
        return track;
    }

    /** Play a track from `prepare` (instant when the file is cached). */
    public async playPrepared(track: Track, onFinish: () => void): Promise<void> {
        await this.playTrack(track, onFinish, ++this.reqId);
    }

    // Cached file, else download first (~0.5s via the resolved URL, yt-dlp as fallback inside Fetcher).
    // Not played straight from the stream URL: ffplay on a fresh googlevideo URL dies at ~200ms about half the time.
    private async playTrack(track: Track, onFinish: () => void, req: number): Promise<void> {
        const file = this.fetcher.cachedFile(track) ?? await this.fetcher.ensureFile(track);
        if (req !== this.reqId) return;
        this.play(file, onFinish, { durationSec: track.durationSec });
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
