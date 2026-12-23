import { ChildProcess, spawn, spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { appDir } from './paths';
import { Fetcher, ProgressiveFile, Track } from './fetcher';
import { log } from './log';
import { Settings } from './settings';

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
// ffplay takes this long from spawn to audible sound; position counts from then, so a swap/resume seek lands where
// the listener actually is instead of skipping ahead. Calibration knob: measured ~0.3s on an M-series Mac.
const START_LAG_S = Number(process.env.SOUNDBOUND_START_LAG ?? 0.25);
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

export interface FetcherLike {
    resolve(q: string): Promise<Track>;
    cachedFile(t: Track): string | undefined;
    ensureFile(t: Track): Promise<string>;
    cachedTracks?(): Track[];
    prefetch(t: Track): void;
    progressiveFile?(t: Track): Promise<ProgressiveFile | undefined>;
    /** ~30s clip already downloaded to a local file (fast); undefined = none. */
    preview?(q: string): Promise<{ track: Track; file: string } | undefined>;
}

// Preview playback in progress; the full file is swapped in when ready (see playQuery).
interface Pending { failed: boolean }
interface Streaming { track: Track; file: ProgressiveFile; naturalEnd: boolean; recovering: boolean }

export class Player {
    private readonly dir = path.join(appDir, 'temp');
    private readonly ytUrlPrefix = 'https://www.youtube.com/watch?v=';
    private readonly onChange: () => void;
    private readonly fetcher: FetcherLike;
    private readonly previewDelayMs: number;
    private readonly settings: Settings;
    private pv: Pending | undefined = undefined;
    // Preview clip ended before the full file was ready: state stays Playing (the user did not pause, and a
    // paused/idle state would look wrong or make the menu think the song finished), position frozen at the clip end.
    private waiting = false;
    private streaming: Streaming | undefined;

    // ffplay's CLI only sets startup volume, so changes apply on the next launch/seek.
    public volume = 100;

    // While playing: position = basePos + (now - wallStart). Frozen at basePos while paused.
    private basePos = 0;
    private wallStart = 0;
    private durationSec: number | undefined = undefined;
    private proc: ChildProcess | undefined = undefined;
    private playerState = PlayerState.Idle;
    private currentSongPath = '';
    private activeTrack: Track | undefined;
    private finishCallback: () => void = () => {};
    private reqId = 0;

    public get state(): PlayerState {
        return this.playerState;
    }

    /** Metadata for the currently selected track, when playback came from a resolved/queued item. */
    public get currentTrack(): Track | undefined {
        return this.activeTrack;
    }

    private setCurrentTrack(track: Track | undefined): void {
        this.activeTrack = track;
        this.onChange();
    }

    /** Seconds into the current song (frozen while paused, 0 when idle). */
    public get position(): number {
        if (this.waiting) return this.basePos;
        if (this.playerState === PlayerState.Playing) return this.basePos + Math.max(0, Date.now() / 1000 - this.wallStart);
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
        if (this.waiting) { this.basePos = t; this.onChange(); return; } // clip ended, nothing playing yet
        if (this.streaming) {
            const active = this.streaming;
            this.basePos = t;
            this.waiting = true;
            this.stopProc();
            active.file.cancel();
            active.file.input.destroy();
            this.recoverProgressive(active);
            this.onChange();
            return;
        }
        const paused = this.playerState === PlayerState.Paused;
        if (paused && !canStop) { this.basePos = t; this.onChange(); return; } // Windows: resume() spawns at basePos
        this.launch(t, paused);
    }

    constructor(opts?: { onChange?: () => void; fetcher?: FetcherLike; previewDelayMs?: number; settings?: Settings }) {
        this.onChange = opts?.onChange ?? (() => {});
        this.fetcher = opts?.fetcher ?? new Fetcher();
        this.previewDelayMs = opts?.previewDelayMs ?? 1500;
        this.settings = opts?.settings ?? new Settings();
        fs.mkdirSync(this.dir, { recursive: true });
        this.pruneCache(this.settings.get('cacheAgeDays'));
        process.on('exit', () => killProc(this.proc));
    }

    // Drop cached audio not touched for `days` days (temp/ otherwise grows forever).
    private pruneCache(days: number): void {
        if (days <= 0) return;
        const cutoff = Date.now() - days * 86_400_000;
        for (const dir of [this.dir, path.join(this.dir, 'audio')]) {
            if (!fs.existsSync(dir)) continue;
            for (const f of fs.readdirSync(dir)) {
                const p = path.join(dir, f);
                if (/\.(mp3|wav|m4a|webm|opus|mp4)$/.test(f) && fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p);
            }
        }
    }

    public async searchId(keyword: string): Promise<string> {
        return (await this.fetcher.resolve(keyword)).id;
    }

    public async searchUrl(keyword: string): Promise<string | undefined> {
        return (await this.fetcher.resolve(keyword)).webUrl;
    }

    public searchAndPlay(keyword: string, onFinish: () => void): Promise<void> {
        return this.playQuery({ keyword }, onFinish);
    }

    public playId(id: string, onFinish: () => void): Promise<void> {
        return this.playQuery({ id }, onFinish);
    }

    /**
     * Play a song; if the full file is not ready within previewDelayMs, play a short preview clip meanwhile and
     * swap to the full file at the same position once it arrives. Resolves once playback started (preview or full),
     * rejects only if nothing could be played.
     */
    public async playQuery(item: { keyword?: string; id?: string }, onFinish: () => void): Promise<void> {
        const req = ++this.reqId;
        if (this.pv) { this.finishCallback = () => {}; this.pv = undefined; this.waiting = false; } // old preview is replaced
        const q = item.id ? this.ytUrlPrefix + item.id : item.keyword ?? '';
        let track: Track | undefined;
        type Value = { track: Track; file: string } | { track: Track; progressive: ProgressiveFile };
        type Out = { v: Value } | { e: unknown };
        const outcome: Promise<Out> = (async () => {
            track = await this.fetcher.resolve(q);
            if (req === this.reqId) this.setCurrentTrack(track);
            const cached = this.fetcher.cachedFile(track);
            if (cached) return { track, file: cached };
            if (process.env.SOUNDBOUND_PROGRESSIVE === '1' || this.settings.get('progressive')) {
                const progressive = await this.fetcher.progressiveFile?.(track);
                if (progressive) return { track, progressive };
            }
            return { track, file: await this.fetcher.ensureFile(track) };
        })().then((v): Out => ({ v }), (e): Out => ({ e }));
        let res: Out | undefined;
        void outcome.then(o => { res = o; });
        const startFull = (o: Out) => {
            if (req !== this.reqId) return;
            if ('e' in o) throw o.e;
            if ('progressive' in o.v) this.beginProgressive(o.v.track, o.v.progressive, onFinish);
            else this.begin(o.v.file, onFinish, o.v.track.durationSec);
        };
        const first = await Promise.race([outcome, new Promise<undefined>(r => setTimeout(r, this.previewDelayMs))]);
        if (first) return startFull(first);
        log('play:preview_wait', { q, req });
        let pv: { track: Track; file: string } | undefined;
        try { pv = await this.fetcher.preview?.(q); } catch { /* no preview: wait for the full file */ }
        if (req !== this.reqId) return;
        if (!pv || res) {
            log('play:no_preview', { q, reason: pv ? 'full_ready' : 'none', req });
            return startFull(res ?? await outcome);
        }
        log('play:preview_start', { q, file: pv.file.slice(-40), req });
        const pending: Pending = { failed: false };
        this.begin(pv.file, onFinish, (track as Track | undefined)?.durationSec);
        this.pv = pending;
        void outcome.then(o => this.onFull(pending, req, o));
    }

    private beginProgressive(track: Track, file: ProgressiveFile, onFinish: () => void): void {
        this.stopStreaming();
        this.pv = undefined;
        this.waiting = false;
        this.currentSongPath = '';
        this.durationSec = track.durationSec;
        this.finishCallback = onFinish;
        const active: Streaming = { track, file, naturalEnd: false, recovering: false };
        this.streaming = active;
        this.launchPipe(file.input);

        file.complete.then((path) => {
            if (this.streaming !== active) return;
            if (active.naturalEnd) { this.finishNatural(); return; }
            this.currentSongPath = path;
            const at = this.position;
            this.streaming = undefined;
            this.waiting = false;
            if (this.playerState === PlayerState.Playing) this.launch(at, false);
        }).catch(() => {
            this.recoverProgressive(active);
        });
    }

    /** Complete the seekable cache file after an interrupted pipe, then resume in the current player state. */
    private recoverProgressive(active: Streaming): void {
        if (this.streaming !== active || active.recovering) return;
        active.recovering = true;
        void this.fetcher.ensureFile(active.track).then((file) => {
            if (this.streaming !== active) return;
            this.currentSongPath = file;
            const at = this.position;
            this.streaming = undefined;
            this.waiting = false;
            if (this.playerState === PlayerState.Playing) this.launch(at, false);
            else this.onChange(); // paused; resume() will launch the local file at basePos
        }).catch(() => {
            if (this.streaming !== active) return;
            this.streaming = undefined;
            this.waiting = false;
            this.finishNatural();
        });
    }

    private finishNatural(): void {
        this.streaming = undefined;
        this.waiting = false;
        this.setState(PlayerState.Idle);
        this.finishCallback();
    }

    private stopStreaming(): void {
        const active = this.streaming;
        this.streaming = undefined;
        if (active) {
            active.file.cancel();
            active.file.input.destroy();
        }
    }

    // Full file settled while a preview is playing or waiting.
    private onFull(pending: Pending, req: number, o: { v: { track: Track; file: string } | { track: Track; progressive: ProgressiveFile } } | { e: unknown }): void {
        if (this.pv !== pending || req !== this.reqId) return;
        if ('e' in o) {
            pending.failed = true; // let the clip finish, then finish once (see ended)
            if (this.waiting) this.ended();
            return;
        }
        if ('progressive' in o.v) {
            const track = o.v.track;
            // A preview owns playback; drain the pipe while the progressive downloader finishes the cache file.
            o.v.progressive.input.resume();
            void o.v.progressive.complete.then(file => this.onFull(pending, req, { v: { track, file } }))
                .catch(e => this.onFull(pending, req, { e }));
            return;
        }
        const t = this.waiting ? 0 : this.position; // preview ended before full file: restart from 0
        log('play:swap', { at: Math.round(t * 10) / 10, was_waiting: this.waiting, file: o.v.file.slice(-40) });
        this.pv = undefined;
        this.waiting = false;
        this.currentSongPath = o.v.file;
        this.durationSec = o.v.track.durationSec ?? probeDuration(o.v.file);
        this.seek(t); // relaunches (or stays paused) at the same position with current volume
    }

    // ffplay exited on its own (or failed to start).
    private ended(exitCode: number | null = 0): void {
        log('ffplay:exit', { code: exitCode, pos: Math.round(this.position * 10) / 10, state: this.streaming ? 'streaming' : this.pv ? 'preview' : 'full', waiting: this.waiting });
        if (this.streaming) {
            this.basePos = Math.min(this.position, this.durationSec ?? Infinity);
            this.waiting = true;
            if (exitCode === 0) this.streaming.naturalEnd = true;
            this.onChange();
            return;
        }
        if (this.pv && !this.pv.failed) {
            this.basePos = Math.min(this.position, this.durationSec ?? Infinity);
            this.waiting = true;
            this.onChange();
            return;
        }
        this.pv = undefined;
        this.waiting = false;
        this.setState(PlayerState.Idle);
        log('play:finish', { pos: Math.round(this.basePos * 10) / 10 });
        this.finishCallback();
    }

    /** Resolve and download a song without playing it (queue look-ahead). `keyword` may be a search or a watch URL. */
    public async prepare(item: { keyword?: string; id?: string }): Promise<Track> {
        const track = await this.fetcher.resolve(item.id ? this.ytUrlPrefix + item.id : item.keyword ?? '');
        await (this.fetcher.cachedFile(track) ?? this.fetcher.ensureFile(track));
        return track;
    }

    /** Songs already on disk (offline playback). */
    public cachedTracks(): Track[] {
        return this.fetcher.cachedTracks?.() ?? [];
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
        this.setCurrentTrack(track);
        this.begin(file, onFinish, track.durationSec);
    }

    /** `source` is a local path or an http(s) URL (ffplay has no reconnect option, so streams don't auto-reconnect). */
    public play(source: string, onFinish: () => void, opts?: { startAt?: number; durationSec?: number }): void {
        this.reqId++; // invalidate any in-flight playQuery
        this.setCurrentTrack(undefined);
        this.begin(source, onFinish, opts?.durationSec, opts?.startAt);
    }

    private begin(source: string, onFinish: () => void, durationSec?: number, startAt?: number): void {
        this.stopStreaming();
        this.pv = undefined;
        this.waiting = false;
        this.currentSongPath = source;
        this.finishCallback = onFinish;
        this.durationSec = durationSec ?? (/^https?:\/\//i.test(source) ? undefined : probeDuration(source));
        this.launch(Math.max(0, startAt ?? 0), false);
    }

    public play_pause(): void {
        if (this.playerState === PlayerState.Playing) this.pause();
        else if (this.playerState === PlayerState.Paused) this.resume();
    }

    public pause(): void {
        if (this.playerState !== PlayerState.Playing) return;
        this.basePos = this.position;
        if (this.streaming) {
            const active = this.streaming;
            this.waiting = true;
            this.stopProc();
            active.file.cancel();
            active.file.input.destroy();
            this.setState(PlayerState.Paused);
            this.recoverProgressive(active);
            return;
        }
        if (canStop && this.proc) this.proc.kill('SIGSTOP');
        else this.stopProc(); // Windows: kill, resume respawns at basePos
        this.setState(PlayerState.Paused);
    }

    public resume(): void {
        if (this.playerState !== PlayerState.Paused) return;
        if (this.waiting) { this.setState(PlayerState.Playing); return; } // nothing to respawn yet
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
        log('ffplay:spawn', { src: this.currentSongPath.slice(-50), at: Math.round(offsetSeconds * 10) / 10, paused: startPaused });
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
        this.wallStart = Date.now() / 1000 + START_LAG_S;
        const done = () => {
            if (this.proc !== p) return;
            this.proc = undefined;
            this.ended(1);
        };
        p.on('exit', (code) => {
            if (this.proc !== p) return;
            this.proc = undefined;
            this.ended(code);
        });
        p.on('error', done);
        if (startPaused && canStop) p.kill('SIGSTOP');
        this.setState(startPaused ? PlayerState.Paused : PlayerState.Playing);
    }

    private launchPipe(input: NodeJS.ReadableStream): void {
        this.stopProc();
        const p = spawn(bin('ffplay'), [
            '-loglevel', 'quiet', '-nodisp', '-autoexit', '-volume', `${this.volume}`, '-i', 'pipe:0',
        ], { stdio: ['pipe', 'ignore', 'ignore'] });
        this.proc = p;
        this.basePos = 0;
        this.wallStart = Date.now() / 1000 + START_LAG_S;
        const done = () => {
            if (this.proc !== p) return;
            this.proc = undefined;
            this.ended(1);
        };
        p.on('exit', (code) => {
            if (this.proc !== p) return;
            this.proc = undefined;
            this.ended(code);
        });
        p.on('error', done);
        input.pipe(p.stdin!);
        this.setState(PlayerState.Playing);
    }

    private setState(s: PlayerState): void {
        this.playerState = s;
        this.onChange();
    }
}
