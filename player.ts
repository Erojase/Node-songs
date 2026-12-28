import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { finished } from 'stream';
import { Crossfade, crossfade } from './crossfade';
import { appDir, dataDir } from './paths';
import { Fetcher, ProgressiveFile, Track } from './fetcher';
import { log } from './log';
import { Mpv, mpvInstalled } from './mpv';
import { Settings } from './settings';

export enum PlayerState {
    Idle = 0,
    Paused = 1,
    Playing = 2
}

const resourcesDir = path.join(appDir, 'resources');
const win = process.platform === 'win32';

function bin(name: string): string {
    if (process.platform === 'linux') {
        const packaged = path.join(resourcesDir, name);
        return fs.existsSync(packaged) ? packaged : name;
    }
    return path.join(resourcesDir, win && !name.endsWith('.exe') ? name + '.exe' : name);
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
interface Pending { title: string; error?: unknown }
interface Streaming { track: Track; file: ProgressiveFile; naturalEnd: boolean; recovering: boolean }

export class Player {
    private readonly dir = path.join(dataDir, 'temp');
    private readonly ytUrlPrefix = 'https://www.youtube.com/watch?v=';
    private readonly onChange: () => void;
    private readonly onError: (message: string) => void;
    private readonly fetcher: FetcherLike;
    private readonly previewDelayMs: number;
    private readonly settings: Settings;
    private pv: Pending | undefined = undefined;
    // Preview clip ended before the full file was ready: state stays Playing (the user did not pause, and a
    // paused/idle state would look wrong or make the menu think the song finished), position frozen at the clip end.
    private waiting = false;
    private streaming: Streaming | undefined;

    private volumePercent: number;
    // Position while there is no process to ask (waiting, or paused after the process went away).
    private basePos = 0;
    private durationSec: number | undefined = undefined;
    private mpv: Mpv | undefined = undefined;
    // Swap from this.mpv to currentSongPath in progress; any interruption is just a relaunch of currentSongPath.
    private fading: Crossfade | undefined;
    private playerState = PlayerState.Idle;
    private currentSongPath = '';
    private activeTrack: Track | undefined;
    private finishCallback: () => void = () => {};
    private reqId = 0;

    public get state(): PlayerState {
        return this.playerState;
    }

    /** 0-100, applied to the live process. */
    public get volume(): number {
        return this.volumePercent;
    }

    public set volume(volume: number) {
        this.volumePercent = volume;
        this.mpv?.setVolume(volume);
        this.fading?.setVolume(volume);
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
        if (this.playerState === PlayerState.Idle) return 0;
        return this.waiting || !this.mpv ? this.basePos : this.mpv.position;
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
        if (this.fading) { this.launch(t, false); return; }
        const paused = this.playerState === PlayerState.Paused;
        // mpv ends the file on a seek to its end, even while paused
        if (paused && this.durationSec !== undefined) t = Math.min(t, Math.max(0, this.durationSec - 0.2));
        if (this.mpv) this.mpv.seek(t);
        else this.basePos = t; // resume() launches here
        this.onChange();
    }

    constructor(opts?: { onChange?: () => void; onError?: (message: string) => void; fetcher?: FetcherLike; previewDelayMs?: number; settings?: Settings }) {
        this.onChange = opts?.onChange ?? (() => {});
        this.onError = opts?.onError ?? (() => {});
        this.fetcher = opts?.fetcher ?? new Fetcher();
        this.previewDelayMs = opts?.previewDelayMs ?? 0;
        this.settings = opts?.settings ?? new Settings();
        const saved = this.settings.get('volume'); // settings.json is hand-editable
        this.volumePercent = Number.isFinite(saved) ? Math.min(100, Math.max(0, saved)) : 100;
        fs.mkdirSync(this.dir, { recursive: true });
        this.pruneCache(this.settings.get('cacheAgeDays'));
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

    /** Metadata of a watch URL. Cached, so playing it afterwards does not resolve it again. */
    public lookup(url: string): Promise<Track> {
        return this.fetcher.resolve(url);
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
        if (!mpvInstalled()) throw new Error('mpv not found. Install mpv to play songs.');
        const req = ++this.reqId;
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
        try { pv = await Promise.race([this.fetcher.preview?.(q), outcome.then(() => undefined)]); } catch { /* no preview: wait for the full file */ }
        if (req !== this.reqId) return;
        if (!pv || res) {
            log('play:no_preview', { q, reason: res ? 'full_ready' : 'none', req });
            return startFull(res ?? await outcome);
        }
        log('play:preview_start', { q, file: pv.file.slice(-40), req });
        const pending: Pending = { title: pv.track.title };
        this.begin(pv.file, onFinish, (track as Track | undefined)?.durationSec);
        this.pv = pending;
        void outcome.then(o => this.onFull(pending, o));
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
            if (this.playerState === PlayerState.Playing) this.swap(at);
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
        }).catch((e) => {
            if (this.streaming !== active) return;
            this.streaming = undefined;
            this.waiting = false;
            this.cutShort(active.track.title, e);
            this.finishNatural();
        });
    }

    private cutShort(title: string, e: unknown): void {
        this.onError(`Could not finish "${title}" (${e instanceof Error ? e.message : String(e)})`);
    }

    private finishNatural(): void {
        this.stopProc();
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

    // Full file settled while a preview is playing or waiting. A newer request that has not started yet does not
    // matter: it may still fail, and then this song goes on.
    private onFull(pending: Pending, o: { v: { track: Track; file: string } | { track: Track; progressive: ProgressiveFile } } | { e: unknown }): void {
        if (this.pv !== pending) return;
        if ('e' in o) {
            pending.error = o.e; // let the clip finish, then finish once (see ended)
            if (this.waiting) this.ended();
            return;
        }
        if ('progressive' in o.v) {
            const track = o.v.track;
            // A preview owns playback; drain the pipe while the progressive downloader finishes the cache file.
            o.v.progressive.input.resume();
            void o.v.progressive.complete.then(file => this.onFull(pending, { v: { track, file } }))
                .catch(e => this.onFull(pending, { e }));
            return;
        }
        const t = this.waiting ? 0 : this.position; // preview ended before full file: restart from 0
        log('play:swap', { at: Math.round(t * 10) / 10, was_waiting: this.waiting, file: o.v.file.slice(-40) });
        this.pv = undefined;
        this.waiting = false;
        this.currentSongPath = o.v.file;
        this.markPlayed(o.v.file);
        this.durationSec = o.v.track.durationSec ?? probeDuration(o.v.file);
        this.swap(t);
    }

    // Move to currentSongPath: crossfade when something is sounding, else launch it at `at`.
    private swap(at: number): void {
        if (this.playerState !== PlayerState.Playing || !this.mpv || at <= 0) {
            this.launch(at, this.playerState === PlayerState.Paused);
            return;
        }
        const fade = this.fading = crossfade(this.mpv, this.currentSongPath, this.volume);
        void fade.done.then(ok => {
            if (this.fading !== fade) return;
            if (!ok) { this.launch(this.position, false); return; }
            this.fading = undefined;
            this.attach(fade.incoming);
        });
    }

    // mpv exited on its own, failed to start or lost its input.
    private ended(exitCode: number | null = 0): void {
        if (this.fading) { this.launch(this.position, false); return; } // the preview ran out mid-swap
        this.basePos = this.position;
        this.stopProc();
        log('mpv:exit', { code: exitCode, pos: Math.round(this.position * 10) / 10, state: this.streaming ? 'streaming' : this.pv ? 'preview' : 'full', waiting: this.waiting });
        // Gone while paused (a seek past the real end, a crash): not a finish, resume() relaunches at basePos.
        if (this.playerState === PlayerState.Paused && !this.waiting) { this.onChange(); return; }
        if (this.streaming) {
            this.basePos = Math.min(this.position, this.durationSec ?? Infinity);
            this.waiting = true;
            if (exitCode === 0) this.streaming.naturalEnd = true;
            this.onChange();
            return;
        }
        const cut = this.pv;
        if (cut && cut.error === undefined) {
            this.basePos = Math.min(this.position, this.durationSec ?? Infinity);
            this.waiting = true;
            this.onChange();
            return;
        }
        this.pv = undefined;
        this.waiting = false;
        this.setState(PlayerState.Idle);
        log('play:finish', { pos: Math.round(this.basePos * 10) / 10 });
        if (cut) this.cutShort(cut.title, cut.error);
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
    // Not played straight from the stream URL: a fresh googlevideo URL dies at ~200ms about half the time.
    private async playTrack(track: Track, onFinish: () => void, req: number): Promise<void> {
        const file = this.fetcher.cachedFile(track) ?? await this.fetcher.ensureFile(track);
        if (req !== this.reqId) return;
        this.setCurrentTrack(track);
        this.begin(file, onFinish, track.durationSec);
    }

    /** `source` is a local path or an http(s) URL (streams don't auto-reconnect). */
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
        this.markPlayed(source);
        this.finishCallback = onFinish;
        this.durationSec = durationSec ?? (/^https?:\/\//i.test(source) ? undefined : probeDuration(source));
        this.launch(Math.max(0, startAt ?? 0), false);
    }

    // pruneCache and evictBySize go by mtime, so a played file must look fresh.
    private markPlayed(file: string): void {
        const now = new Date();
        try { fs.utimesSync(file, now, now); } catch { /* a URL, or deleted meanwhile: playback reports it */ }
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
        if (this.fading) { this.launch(this.basePos, true); return; }
        this.mpv?.setPaused(true);
        this.setState(PlayerState.Paused);
    }

    public resume(): void {
        if (this.playerState !== PlayerState.Paused) return;
        if (this.waiting) { this.setState(PlayerState.Playing); return; } // nothing to respawn yet
        if (this.mpv) {
            this.mpv.setPaused(false);
            this.setState(PlayerState.Playing);
        } else this.launch(this.basePos, false);
    }

    // Kill silently: detaching this.mpv and this.fading first makes their handlers ignore it.
    private stopProc(): void {
        const m = this.mpv, fade = this.fading;
        this.mpv = undefined;
        this.fading = undefined;
        fade?.cancel();
        m?.kill();
    }

    private launch(offsetSeconds: number, startPaused: boolean): void {
        log('mpv:spawn', { src: this.currentSongPath.slice(-50), at: Math.round(offsetSeconds * 10) / 10, paused: startPaused });
        this.stopProc();
        this.attach(new Mpv(this.currentSongPath, { volume: this.volume, start: offsetSeconds, paused: startPaused }));
        this.setState(startPaused ? PlayerState.Paused : PlayerState.Playing);
    }

    private launchPipe(input: NodeJS.ReadableStream): void {
        this.stopProc();
        const m = new Mpv('-', { volume: this.volume, stdin: input });
        this.attach(m);
        // mpv sees no end of file when its source breaks
        finished(input, { writable: false }, e => { if (e && this.mpv === m) this.ended(1); });
        this.setState(PlayerState.Playing);
    }

    private attach(m: Mpv): void {
        this.mpv = m;
        m.onExit = code => { if (this.mpv === m) this.ended(code); };
        // Without IPC it may still play, but cannot be controlled: treat it as a failed launch.
        void m.ready.then(ok => { if (!ok && this.mpv === m) this.ended(1); });
    }

    private setState(s: PlayerState): void {
        this.playerState = s;
        this.onChange();
    }
}
