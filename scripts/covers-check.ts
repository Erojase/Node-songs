import assert from "assert";
import fs from "fs";
import os from "os";
import path from "path";
import { Covers } from "../covers";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const watch = (id: string) => `https://www.youtube.com/watch?v=${id}`;
const id = (n: number) => `song_${String(n).padStart(6, "0")}`;
// file work has no fixed duration (a Windows runner takes far more than 30ms), so wait for the result itself
const until = async (done: () => boolean) => {
    for (const end = Date.now() + 5000; !done() && Date.now() < end;) await sleep(5);
};
const jpeg = (size = 100) => new Uint8Array(size).fill(1).map((b, i) => [0xff, 0xd8, 0xff][i] ?? b);

async function main() {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "soundbound-covers-")), "covers");
    const calls: string[] = [];
    let busy = 0, most = 0;
    let answer: (url: string) => Response | Promise<Response> = () => new Response(jpeg());
    const fetcher = async (url: string) => {
        calls.push(url);
        most = Math.max(most, ++busy);
        await sleep(2);
        try { return await answer(url); } finally { busy--; }
    };
    const start = (more = {}) => {
        const found: [string, string][] = [];
        return { found, covers: new Covers((link, file) => found.push([link, file]), { dir, fetcher, ...more }) };
    };

    // downloaded once, reported with the link it was asked for
    let { covers, found } = start();
    for (let i = 0; i < 3; i++) covers.want(watch(id(1)));
    assert.deepStrictEqual(calls, [], "want() itself does no work");
    await until(() => found.length === 1);
    const file = path.join(dir, id(1) + ".jpg");
    assert.deepStrictEqual(calls, [`https://i.ytimg.com/vi/${id(1)}/mqdefault.jpg`]);
    assert.deepStrictEqual(found, [[watch(id(1)), file]]);
    assert.deepStrictEqual(new Uint8Array(fs.readFileSync(file)), jpeg());

    // the next launch finds it on disk
    ({ covers, found } = start());
    covers.want(watch(id(1)));
    await until(() => found.length === 1);
    assert.deepStrictEqual([found.length, calls.length], [1, 1]);

    // only YouTube ids reach the network or the disk
    for (const link of [undefined, null, "", "song", "https://example.com/a.jpg", watch("../../../x"), watch("short"), "u/song a"]) covers.want(link);
    await sleep(20);
    assert.strictEqual(calls.length, 1);

    // answers that are not a small JPEG are dropped, and leave nothing behind
    const endless = () => new Response(new ReadableStream({ pull: (c) => c.enqueue(new Uint8Array(1000)) }));
    for (const [n, bad] of ([
        () => new Response("no", { status: 404 }), () => new Response("<html>"), () => new Response(jpeg(5000)),
        () => { throw new Error("offline"); },
        endless, () => new Response(null),
    ] as (() => Response)[]).entries()) {
        answer = bad;
        ({ covers, found } = start({ maxBytes: 4000 }));
        covers.want(watch(id(10 + n)));
        await sleep(20);
        assert.deepStrictEqual(found, [], `answer ${n}`);
    }
    assert.deepStrictEqual(fs.readdirSync(dir), [id(1) + ".jpg"]);

    // a failure is retried later, not at every mention
    calls.length = 0;
    answer = () => { throw new Error("offline"); };
    ({ covers, found } = start({ retryMs: 40 }));
    covers.want(watch(id(2)));
    await sleep(15);
    covers.want(watch(id(2)));
    await sleep(40);
    assert.strictEqual(calls.length, 1);
    answer = () => new Response(jpeg());
    covers.want(watch(id(2)));
    await until(() => found.length === 1);
    assert.deepStrictEqual([calls.length, found.length], [2, 1]);

    // a bounded folder: the longest unused go first, and the ones of this session stay
    fs.utimesSync(file, 1, 1);
    fs.utimesSync(path.join(dir, id(2) + ".jpg"), 2, 2);
    most = 0;
    ({ covers, found } = start({ maxFiles: 8 }));
    covers.want(watch(id(1)));
    for (let n = 20; n < 40; n++) covers.want(watch(id(n)));
    await until(() => found.length === 8);
    const names = fs.readdirSync(dir).sort();
    assert.strictEqual(names.length, 8);
    assert.ok(names.includes(id(1) + ".jpg") && !names.includes(id(2) + ".jpg"));
    assert.deepStrictEqual(found.map(([, f]) => path.basename(f)).sort(), names, "every reported cover exists");
    assert.ok(most <= 4, `${most} at once`);

    // no folder to write to: no covers, no crash
    fs.rmSync(dir, { recursive: true });
    fs.writeFileSync(dir, "");
    ({ covers, found } = start());
    covers.want(watch(id(1)));
    await sleep(20);
    assert.deepStrictEqual(found, []);

    fs.rmSync(path.dirname(dir), { recursive: true });
    console.log("covers-check ok");
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
