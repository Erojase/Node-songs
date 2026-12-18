import assert from 'assert';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { Fetcher, Track } from '../fetcher';
import { Resolver } from '../resolver';

const CHUNK = 1_000_000;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'progressive-check-'));
const fetcher = (dir: string) => new Fetcher({ cacheDir: dir, resolver: new Resolver({ full: [] }) });
type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;

async function server(handler: Handler): Promise<{ url: string; close(): Promise<void> }> {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => srv.once('listening', resolve));
    const addr = srv.address() as { port: number };
    return {
        url: `http://127.0.0.1:${addr.port}/audio?mime=audio%2Fmp4`,
        close: () => new Promise(resolve => {
            srv.closeAllConnections();
            srv.close(() => resolve());
        }),
    };
}

function track(url: string, id: string): Track {
    return { id, title: id, streamUrl: url, source: 'fixture' };
}

function ranged(body: Buffer, req: http.IncomingMessage, res: http.ServerResponse) {
    const m = /bytes=(\d+)-(\d+)/.exec(String(req.headers.range ?? ''));
    if (!m) { res.writeHead(400).end(); return; }
    const start = Number(m[1]);
    const end = Math.min(Number(m[2]), body.length - 1);
    res.writeHead(206, {
        'content-range': `bytes ${start}-${end}/${body.length}`,
        'content-type': 'audio/mp4',
        'accept-ranges': 'bytes',
    });
    res.end(body.subarray(start, end + 1));
}

async function main() {
    try {
        // Range requests finish out of order, but the pipe and final file must match source byte order.
        {
            const body = Buffer.alloc(3 * CHUNK + 217_019);
            for (let i = 0; i < body.length; i++) body[i] = (i * 31 + (i >>> 8)) & 255;
            const svc = await server((req, res) => {
                const start = Number(/bytes=(\d+)-/.exec(String(req.headers.range))?.[1] ?? 0);
                const delay = start === CHUNK ? 60 : start === 2 * CHUNK ? 5 : 15;
                setTimeout(() => ranged(body, req, res), delay);
            });
            try {
                const f = fetcher(path.join(tmp, 'ordered'));
                const p = await f.progressiveFile(track(svc.url, 'ordered'));
                assert.ok(p, 'range source should enter progressive mode');
                const parts: Buffer[] = [];
                for await (const chunk of p.input) parts.push(Buffer.from(chunk));
                const file = await p.complete;
                assert.deepStrictEqual(Buffer.concat(parts), body, 'pipe bytes are ordered and complete');
                assert.deepStrictEqual(fs.readFileSync(file), body, 'cache bytes are ordered and complete');
                assert.strictEqual(path.extname(file), '.m4a');
                assert.ok(!fs.existsSync(path.join(tmp, 'ordered', 'ordered.stream.part')));
            } finally { await svc.close(); }
        }

        // A server that ignores Range is rejected before the pipe is offered to the player.
        {
            const svc = await server((_req, res) => res.writeHead(200, { 'content-type': 'audio/mp4' }).end(Buffer.alloc(1024)));
            try {
                assert.strictEqual(await fetcher(path.join(tmp, 'ignore-range')).progressiveFile(track(svc.url, 'ignored')), undefined);
            } finally { await svc.close(); }
        }

        // A mid-transfer disconnect rejects completion and removes the incomplete cache part.
        {
            const body = Buffer.alloc(3 * CHUNK, 7);
            const svc = await server((req, res) => {
                const start = Number(/bytes=(\d+)-/.exec(String(req.headers.range))?.[1] ?? 0);
                if (start >= CHUNK) {
                    res.writeHead(206, { 'content-range': `bytes ${start}-${start + CHUNK - 1}/${body.length}` });
                    res.write(Buffer.alloc(100));
                    res.destroy();
                    return;
                }
                ranged(body, req, res);
            });
            try {
                const dir = path.join(tmp, 'disconnect');
                const p = await fetcher(dir).progressiveFile(track(svc.url, 'broken'));
                assert.ok(p);
                await assert.rejects(p.complete);
                assert.ok(!fs.existsSync(path.join(dir, 'broken.stream.part')));
            } finally { await svc.close(); }
        }

        // Cancellation aborts sibling range requests and leaves no apparent cache entry.
        {
            const body = Buffer.alloc(3 * CHUNK, 9);
            const svc = await server((req, res) => {
                const start = Number(/bytes=(\d+)-/.exec(String(req.headers.range))?.[1] ?? 0);
                if (start === 0) { ranged(body, req, res); return; }
                // Leave later ranges unanswered until the client aborts them.
            });
            try {
                const dir = path.join(tmp, 'cancel');
                const p = await fetcher(dir).progressiveFile(track(svc.url, 'cancelled'));
                assert.ok(p);
                await new Promise(resolve => setTimeout(resolve, 20));
                p.cancel();
                await assert.rejects(p.complete);
                assert.ok(!fs.existsSync(path.join(dir, 'cancelled.stream.part')));
                assert.strictEqual(fetcher(dir).cachedFile(track(svc.url, 'cancelled')), undefined);
            } finally { await svc.close(); }
        }

        // A filesystem collision at the temporary path fails before exposing a stream.
        {
            const body = Buffer.alloc(1024, 3);
            const svc = await server((req, res) => ranged(body, req, res));
            try {
                const dir = path.join(tmp, 'disk-error');
                fs.mkdirSync(dir, { recursive: true });
                fs.mkdirSync(path.join(dir, 'disk.stream.part'));
                assert.strictEqual(await fetcher(dir).progressiveFile(track(svc.url, 'disk')), undefined);
            } finally { await svc.close(); }
        }

        console.log('progressive-check OK');
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}

main().catch(e => { console.error(e); process.exitCode = 1; });
