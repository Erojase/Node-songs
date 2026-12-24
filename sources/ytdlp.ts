import { ChildProcess, execFile, ExecFileOptions } from 'child_process';
import path from 'path';
import { appDir } from '../paths';

const win = process.platform === 'win32';

function ytDlpName(): string {
    return process.platform === 'darwin' ? 'yt-dlp_macos' : win ? 'yt-dlp.exe' : 'yt-dlp_linux';
}

/** YTDLP_BIN overrides the pinned binary (tests, or a faster-starting system install). */
export function ytDlpPath(): string {
    return process.env.YTDLP_BIN || path.join(appDir, 'resources', ytDlpName());
}

const live = new Set<ChildProcess>();
process.on('exit', () => live.forEach(c => c.kill('SIGKILL')));

/** A .js YTDLP_BIN runs under this Node: Windows cannot execFile a script, and the checks' fakes must run there. */
export function execYtDlp(args: string[], options: ExecFileOptions, done: (err: Error | null, stdout: string, stderr: string) => void): void {
    const bin = ytDlpPath();
    const script = /\.[cm]?js$/.test(bin);
    args = ['--encoding', 'utf-8', ...args]; // Windows would print titles in the legacy code page
    const child = execFile(script ? process.execPath : bin, script ? [bin, ...args] : args, options, (err, stdout, stderr) => {
        live.delete(child);
        done(err, String(stdout), String(stderr));
    });
    live.add(child);
}

export function runYtDlp(args: string[], timeoutMs = 30000): Promise<string> {
    return new Promise((resolve, reject) => {
        execYtDlp(args, { maxBuffer: 16 * 1024 * 1024, timeout: timeoutMs }, (err, stdout, stderr) => {
            if (err) reject(new Error(`yt-dlp failed: ${stderr.trim().split('\n').pop() || err.message}`));
            else resolve(stdout);
        });
    });
}
