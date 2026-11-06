import { execFile } from 'child_process';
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

export function runYtDlp(args: string[], timeoutMs = 30000): Promise<string> {
    return new Promise((resolve, reject) => {
        execFile(ytDlpPath(), args, { maxBuffer: 16 * 1024 * 1024, timeout: timeoutMs }, (err, stdout, stderr) => {
            if (err) reject(new Error(`yt-dlp failed: ${String(stderr).trim().split('\n').pop() || err.message}`));
            else resolve(String(stdout));
        });
    });
}
