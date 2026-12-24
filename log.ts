import fs from 'fs';
import path from 'path';
import { dataDir } from './paths';

const logFile = path.join(dataDir, 'temp', 'playback.log');

export function log(event: string, data?: Record<string, unknown>): void {
    const now = new Date();
    const hms = now.toTimeString().slice(0, 8);
    const ms = String(now.getMilliseconds()).padStart(3, '0');
    const pairs = data
        ? ' ' + Object.entries(data).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(' ')
        : '';
    try {
        fs.mkdirSync(path.dirname(logFile), { recursive: true });
        fs.appendFileSync(logFile, `${hms}.${ms} ${event}${pairs}\n`);
    } catch { /* best-effort */ }
}
