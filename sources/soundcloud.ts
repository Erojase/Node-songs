import { Source, SourceHit } from './types';
import { execFile } from 'node:child_process';
import * as path from 'node:path';

const YTDLP = path.join(__dirname, '..', 'resources', 'yt-dlp_macos');

/** SoundCloud via the pinned yt-dlp (`scsearch1:`). Prints the resolved stream URL; may be HLS (m3u8), which plain Range GET cannot use. */
export class SoundCloudSource implements Source {
    readonly name = 'soundcloud';
    search(query: string): Promise<SourceHit | undefined> {
        return new Promise((resolve, reject) => {
            execFile(YTDLP, ['--no-warnings', '--ignore-errors', '--max-downloads', '1', '-f', 'http_mp3_128/bestaudio/best', '--print', '%(id)s\t%(title)s\t%(uploader)s\t%(duration)s\t%(webpage_url)s\t%(url)s', `scsearch4:${query}`], // 4 candidates: top hits are often DRM-protected (Go+) and yt-dlp refuses those
                { timeout: 15000 }, (err, out, stderr) => {
                    if (err && !out.trim())return reject(new Error(`soundcloud: yt-dlp failed: ${(stderr || err.message).split('\n')[0]}`));
                    const [id, title, artist, dur, webUrl, url] = out.trim().split('\t');
                    if (!id || !url) return resolve(undefined);
                    resolve({ source: this.name, id, title, artist, durationSec: Number(dur) || undefined, streamUrl: url, webUrl });
                });
        });
    }
}
