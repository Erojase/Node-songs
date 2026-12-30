import { ChildProcess, spawn } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { appDir } from './paths';

export function mpvBin(platform: NodeJS.Platform = process.platform): string {
    const bundled = platform === 'win32' ? ['mpv', 'mpv.exe'] : ['mpv.app', 'Contents', 'MacOS', 'mpv'];
    if (process.env.MPV_BIN) return process.env.MPV_BIN;
    if (platform === 'linux') {
        const packaged = path.join(appDir, 'resources', 'mpv');
        // Windows keeps a folder of this name
        return fs.statSync(packaged, { throwIfNoEntry: false })?.isFile() ? packaged : 'mpv';
    }
    return path.join(appDir, 'resources', ...bundled);
}

/** A bare name (Linux) is looked up on PATH, as spawn does. */
export function mpvInstalled(bin = mpvBin()): boolean {
    const dirs = bin === path.basename(bin) ? (process.env.PATH ?? '').split(path.delimiter) : [''];
    return dirs.some(dir => fs.existsSync(path.join(dir, bin)));
}

/** mpv's volume curve is cubic; this maps the linear UI scale (0-100) onto it. */
export function mpvVolume(volume: number): number {
    return 100 * Math.cbrt(volume / 100);
}

export interface MpvOptions { volume: number; start?: number; paused?: boolean; stdin?: NodeJS.ReadableStream }

export function mpvArgs(socketPath: string, source: string, opts: MpvOptions, platform: NodeJS.Platform = process.platform): string[] {
    const args = [
        '--no-config', '--no-video', '--no-terminal', `--input-ipc-server=${socketPath}`,
        '--input-media-keys=no', '--media-controls=no',
        `--volume=${mpvVolume(opts.volume)}`,
    ];
    if (platform === 'darwin') args.push('--macos-app-activation-policy=prohibited');
    if (process.env.MPV_AUDIO_FALLBACK) args.push('--audio-fallback-to-null=yes'); // CI has no sound card
    if (opts.start) args.push(`--start=${opts.start}`);
    if (opts.paused) args.push('--pause');
    args.push(source); // last, so `pgrep -f <file>` finds it
    return args;
}

type Reply = { error: string; data?: unknown } | undefined;
type Pending = (reply: Reply) => void;

const live = new Set<Mpv>();
process.on('exit', () => live.forEach(m => m.kill()));
let count = 0;

/** One mpv process, driven over its JSON IPC socket. */
export class Mpv {
    onExit: (code: number | null) => void = () => {};
    /** false if the socket never connects; never rejects. */
    readonly ready: Promise<boolean>;

    private proc: ChildProcess;
    private socket?: net.Socket;
    private socketPath: string;
    private queue: string[] = [];
    private pending = new Map<number, Pending>();
    private requestId = 0;
    private seekId = 0;
    private seeking = false; // until mpv accepts the seek, time-pos is from before it
    private dead = false;
    private killed = false;
    private failed = false; // IPC is gone for good, though mpv may still be alive
    private isPaused: boolean;
    private time: number;
    private stamp?: number; // when `time` arrived from mpv; unset = frozen

    constructor(source: string, opts: MpvOptions) {
        const name = `sb-${process.pid}-${++count}`;
        this.socketPath = process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : path.join(os.tmpdir(), `${name}.sock`);
        this.isPaused = opts.paused ?? false;
        this.time = opts.start ?? 0;

        const args = mpvArgs(this.socketPath, source, opts);

        this.proc = spawn(mpvBin(), args, { stdio: [opts.stdin ? 'pipe' : 'ignore', 'ignore', 'ignore'] });
        live.add(this);
        this.proc.on('error', () => this.exited(1));
        this.proc.on('exit', code => this.exited(code));
        if (opts.stdin && this.proc.stdin) {
            this.proc.stdin.on('error', () => {}); // EPIPE when mpv stops before the source ends
            opts.stdin.pipe(this.proc.stdin);
        }
        // macOS verifies a freshly copied mpv for ~14s on first launch. MPV_CONNECT_MS is for the checks only.
        this.ready = this.connect(Date.now() + Number(process.env.MPV_CONNECT_MS ?? 20000));
    }

    get position(): number {
        if (this.isPaused || this.stamp === undefined) return this.time;
        return this.time + Math.min(0.25, (Date.now() - this.stamp) / 1000);
    }

    get paused(): boolean {
        return this.isPaused;
    }

    readPosition(): Promise<number | undefined> {
        return new Promise(resolve => this.send(['get_property', 'time-pos'],
            r => resolve(r?.error === 'success' ? r.data as number : undefined)));
    }

    setPaused(paused: boolean): void {
        this.time = this.position;
        this.stamp = undefined;
        this.isPaused = paused;
        this.send(['set_property', 'pause', paused]);
    }

    seek(seconds: number): void {
        this.time = seconds;
        this.stamp = undefined;
        this.seeking = true;
        this.trySeek(seconds, ++this.seekId, 100);
    }

    setVolume(volume: number): void {
        this.send(['set_property', 'volume', mpvVolume(volume)]);
    }

    setSpeed(speed: number): void {
        this.send(['set_property', 'speed', speed]);
    }

    kill(): void {
        this.killed = true;
        this.proc.kill('SIGKILL');
        this.cleanup();
    }

    /** mpv rejects a seek until the file has loaded, so retry unless a newer seek replaced it. */
    private trySeek(seconds: number, id: number, retries: number): void {
        this.send(['seek', seconds, 'absolute+exact'], reply => {
            if (!reply || reply.error === 'success' || retries === 0) {
                if (id === this.seekId) this.seeking = false;
                return;
            }
            setTimeout(() => { if (id === this.seekId) this.trySeek(seconds, id, retries - 1); }, 50);
        });
    }

    private send(command: unknown[], reply?: Pending): void {
        if (this.dead || this.killed || this.failed) return reply?.(undefined);
        const id = ++this.requestId;
        if (reply) this.pending.set(id, reply);
        const line = JSON.stringify({ command, request_id: id }) + '\n';
        if (this.socket) this.socket.write(line);
        else this.queue.push(line);
    }

    private connect(deadline: number): Promise<boolean> {
        return new Promise(resolve => {
            const attempt = () => {
                if (this.dead || this.killed) return resolve(false);
                const socket = net.connect(this.socketPath);
                const retry = () => {
                    socket.destroy();
                    if (Date.now() < deadline) return void setTimeout(attempt, 20);
                    this.disconnected();
                    resolve(false);
                };
                socket.once('error', retry);
                socket.once('connect', () => {
                    socket.removeListener('error', retry);
                    socket.on('error', () => {}); // 'close' follows
                    socket.on('close', () => this.disconnected());
                    if (this.dead || this.killed) { socket.destroy(); return resolve(false); }
                    this.socket = socket;
                    this.listen(socket);
                    socket.write(JSON.stringify({ command: ['observe_property', 1, 'time-pos'] }) + '\n');
                    for (const line of this.queue.splice(0)) socket.write(line);
                    resolve(true);
                });
            };
            attempt();
        });
    }

    private listen(socket: net.Socket): void {
        let buffer = '';
        socket.setEncoding('utf8');
        socket.on('data', chunk => {
            const lines = (buffer + chunk).split('\n');
            buffer = lines.pop()!;
            for (const line of lines) {
                let msg: any;
                try { msg = JSON.parse(line); } catch { continue; }
                if (msg.event === 'property-change' && msg.name === 'time-pos') {
                    if (!this.isPaused && !this.seeking && typeof msg.data === 'number') {
                        this.time = msg.data;
                        this.stamp = Date.now();
                    }
                } else if (msg.request_id !== undefined) {
                    const reply = this.pending.get(msg.request_id);
                    this.pending.delete(msg.request_id);
                    reply?.(msg);
                }
            }
        });
    }

    private exited(code: number | null): void {
        if (this.dead) return; // 'error' and 'exit' can both fire
        this.dead = true;
        this.time = this.position;
        this.stamp = undefined;
        this.cleanup();
        if (!this.killed) this.onExit(code);
    }

    private disconnected(): void {
        this.failed = true;
        this.socket = undefined;
        this.dropPending();
    }

    private dropPending(): void {
        this.queue = [];
        const replies = [...this.pending.values()];
        this.pending.clear();
        replies.forEach(reply => reply(undefined));
    }

    private cleanup(): void {
        live.delete(this);
        this.socket?.destroy();
        this.socket = undefined;
        this.dropPending();
        if (process.platform !== 'win32') fs.rmSync(this.socketPath, { force: true });
    }
}
