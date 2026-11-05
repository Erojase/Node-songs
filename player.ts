import { ChildProcess, execFile, spawn } from 'child_process';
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

function bin(name: string): string {
    return path.join(resourcesDir, win && !name.endsWith('.exe') ? name + '.exe' : name);
}

function ytDlpName(): string {
    return process.platform === 'darwin' ? 'yt-dlp_macos' : win ? 'yt-dlp.exe' : 'yt-dlp_linux';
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

    public volume = 100;

    private startTime = 0;
    private currentTime = 0;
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
        if (this.playerState === PlayerState.Playing) return Date.now() / 1000 - this.startTime;
        return this.playerState === PlayerState.Paused ? this.currentTime : 0;
    }

    /** Length of the current song in seconds, when known. */
    public get duration(): number | undefined {
        return undefined; // ponytail: filled in by the engine rewrite
    }

    /** Jump to an absolute position in seconds. */
    public seek(seconds: number): void {
        if (this.playerState === PlayerState.Idle) return;
        this.launch(Math.max(0, seconds)); // ponytail: respawns ffplay; engine rewrite may do better
    }

    constructor(opts?: { onChange?: () => void }) {
        this.onChange = opts?.onChange ?? (() => {});
        fs.mkdirSync(this.dir, { recursive: true });
        this.pruneCache(30);
        process.on('exit', () => this.proc?.kill());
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

    public play(filePath: string, onFinish: () => void): void {
        this.reqId++; // invalidate any in-flight searchAndPlay
        this.currentSongPath = filePath;
        this.finishCallback = onFinish;
        this.launch(0);
    }

    public play_pause(): void {
        if (this.playerState === PlayerState.Playing) this.pause();
        else if (this.playerState === PlayerState.Paused) this.resume();
    }

    public pause(): void {
        if (this.playerState !== PlayerState.Playing) return;
        this.currentTime = Date.now() / 1000 - this.startTime;
        this.stopProc();
        this.setState(PlayerState.Paused);
    }

    public resume(): void {
        if (this.playerState !== PlayerState.Paused) return;
        this.launch(this.currentTime);
    }

    // Kill silently: detaching this.proc first makes the exit handler ignore it.
    private stopProc(): void {
        const p = this.proc;
        this.proc = undefined;
        p?.kill();
    }

    private launch(offsetSeconds: number): void {
        this.stopProc();
        const p = spawn(bin('ffplay'), [
            '-loglevel', 'quiet',
            '-nodisp', '-autoexit',
            '-volume', `${this.volume}`,
            '-ss', `${offsetSeconds}`,
            '-i', this.currentSongPath,
        ], { stdio: 'ignore' });
        this.proc = p;
        this.currentTime = offsetSeconds;
        this.startTime = Date.now() / 1000 - offsetSeconds;
        const done = () => {
            if (this.proc !== p) return;
            this.proc = undefined;
            this.setState(PlayerState.Idle);
            this.finishCallback();
        };
        p.on('exit', done);
        p.on('error', done);
        this.setState(PlayerState.Playing);
    }

    private setState(s: PlayerState): void {
        this.playerState = s;
        this.onChange();
    }
}
