import fs from 'fs';
import os from 'os';
import path from 'path';
import { Fetcher, ProgressiveFile, Track } from '../fetcher';
import { SoundCloudSource } from '../sources/soundcloud';

const query = process.env.BENCH_QUERY ?? 'radiohead creep';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-progressive-'));
const ms = (start: number) => Date.now() - start;
let activeProgressive: ProgressiveFile | undefined;

async function main() {
    try {
        const progressiveFetcher = new Fetcher({ cacheDir: path.join(tmp, 'progressive') });
        const startResolve = Date.now();
        let track = await progressiveFetcher.resolve(query);
        const resolveMs = ms(startResolve);
        console.log(`query: ${query}`);
        console.log(`resolved: ${track.title} (${track.source ?? 'unknown'}, ${resolveMs}ms)`);

        // The default resolver often selects youtubei's intentional first-megabyte preview URL.
        // For this benchmark only, try SoundCloud's full-source candidate so eligible range streams can be measured.
        if (track.partial || !track.streamUrl || /\.m3u8(?:\?|$)/i.test(track.streamUrl)) {
            const start = Date.now();
            const hit = await new SoundCloudSource().search(query);
            if (hit?.streamUrl && !/\.m3u8(?:\?|$)/i.test(hit.streamUrl)) {
                track = {
                    id: `soundcloud-${hit.id}`, title: hit.title, durationSec: hit.durationSec,
                    webUrl: hit.webUrl, streamUrl: hit.streamUrl, streamHeaders: hit.streamHeaders,
                    source: hit.source, query,
                } satisfies Track;
                console.log(`benchmark source: soundcloud · ${track.title} (${ms(start)}ms)`);
            }
        }

        const startPipe = Date.now();
        activeProgressive = await progressiveFetcher.progressiveFile(track);
        if (!activeProgressive) {
            console.log('progressive: unavailable for this source (partial, HLS, missing URL, or failed first range)');
            return;
        }
        const firstRangeMs = ms(startPipe);
        // The benchmark only measures byte availability and cache completion; it does not play audio.
        activeProgressive.input.resume();
        const progressiveDone = activeProgressive.complete.then(file => ({ file, ms: ms(startPipe) }));
        void progressiveDone.catch(() => {});

        const baseline = new Fetcher({ cacheDir: path.join(tmp, 'baseline') });
        const startPreview = Date.now();
        const preview = await baseline.preview(query);
        const previewMs = ms(startPreview);
        const startFull = Date.now();
        const fullFile = await baseline.ensureFile(track);
        const fullDownloadMs = ms(startFull);
        const progressiveResult = await progressiveDone;

        console.log(`progressive first range: ${firstRangeMs}ms`);
        console.log(`preview clip ready (current fallback): ${preview ? `${previewMs}ms` : 'unavailable'}`);
        const progressiveBytes = fs.statSync(progressiveResult.file).size;
        const fullBytes = fs.statSync(fullFile).size;
        console.log(`progressive cache complete: ${progressiveResult.ms}ms (${progressiveBytes} bytes)`);
        console.log(`full file ready (current download path): ${fullDownloadMs}ms (${fullBytes} bytes)`);
        if (progressiveBytes <= 1_000_000) console.log('note: this asset fits in one range, so it does not measure multi-chunk overlap');
        console.log('Compare repeated runs before changing the default; these timings are not a measurement of audible output latency.');
    } finally {
        activeProgressive?.cancel();
        activeProgressive?.input.destroy();
        await activeProgressive?.complete.catch(() => {});
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}

main().catch(e => { console.error(e); process.exitCode = 1; });
