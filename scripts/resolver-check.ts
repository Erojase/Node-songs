import assert from "assert";
import { Candidate, Resolver } from "../resolver";
import type { Source, SourceHit } from "../sources/types";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Fake source: answers after `ms`, with `hit` (undefined = no match), or throws `fail`. Counts calls. */
function src(name: string, ms: number, hit: Partial<SourceHit> | undefined, fail?: string) {
    const s = {
        name, calls: 0,
        async search(): Promise<SourceHit | undefined> {
            s.calls++;
            await sleep(ms);
            if (fail) throw new Error(fail);
            return hit && { source: name, id: name, title: "Song", streamUrl: `https://${name}/a.mp3`, ...hit };
        },
    };
    return s as Source & { calls: number };
}
const cand = (source: Source, hedgeMs = 0, minMatch?: number): Candidate => ({ source, hedgeMs, minMatch });
const alive = async () => true;

async function main() {
    // fastest source wins, slower ones are not waited for
    let r = new Resolver({ full: [cand(src("slow", 200, {})), cand(src("fast", 20, {}), 0)], probe: alive });
    let t0 = Date.now();
    assert.strictEqual((await r.resolve("q")).source, "fast");
    assert.ok(Date.now() - t0 < 120, "did not wait for the slow source");

    // hedge: the second source only starts after hedgeMs, and wins if the first is slower than that
    const first = src("first", 400, {}), second = src("second", 20, {});
    r = new Resolver({ full: [cand(first), cand(second, 60)], probe: alive });
    t0 = Date.now();
    assert.strictEqual((await r.resolve("q")).source, "second");
    assert.ok(Date.now() - t0 < 250 && Date.now() - t0 >= 60);

    // hedge is NOT started when the first answers in time
    const eager = src("eager", 10, {}), late = src("late", 10, {});
    r = new Resolver({ full: [cand(eager), cand(late, 200)], probe: alive });
    await r.resolve("q");
    await sleep(260);
    assert.strictEqual(late.calls, 0, "hedged source never started");

    // a failing first source starts the next at once (does not wait out the hedge delay)
    r = new Resolver({ full: [cand(src("bad", 10, undefined, "boom")), cand(src("good", 10, {}), 5000)], probe: alive });
    t0 = Date.now();
    assert.strictEqual((await r.resolve("q")).source, "good");
    assert.ok(Date.now() - t0 < 500, "no 5s wait after a failure");

    // dead stream URL: kept as a page URL for yt-dlp when there is one, rejected when there is not
    const dead = async () => false;
    r = new Resolver({ full: [cand(src("yt", 5, { webUrl: "https://yt/watch" }))], probe: dead });
    let h = await r.resolve("q");
    assert.strictEqual(h.streamUrl, undefined);
    assert.strictEqual(h.webUrl, "https://yt/watch");
    r = new Resolver({ full: [cand(src("nopage", 5, {}))], probe: dead });
    await assert.rejects(r.resolve("q"), /stream URL is dead/);

    // HLS playlists are never used as stream URLs
    r = new Resolver({ full: [cand(src("sc", 5, { streamUrl: "https://sc/x/playlist.m3u8?sig=1", webUrl: "https://sc/page" }))], probe: alive });
    h = await r.resolve("q");
    assert.strictEqual(h.streamUrl, undefined);
    assert.strictEqual(h.webUrl, "https://sc/page");

    // match check: a wrong track is rejected and the next source is used
    r = new Resolver({
        full: [cand(src("remix", 5, { artist: "Some DJ", title: "Totally different mashup" }), 0, 0.75), cand(src("right", 30, { artist: "Radiohead", title: "Creep" }), 0)],
        probe: alive,
    });
    assert.strictEqual((await r.resolve("radiohead creep")).source, "right");

    // last resort only runs when every full source failed, and is match-checked too
    const lr = src("archive", 5, { artist: "Radiohead", title: "Creep (live)" });
    r = new Resolver({ full: [cand(src("down", 5, undefined, "offline"))], lastResort: [cand(lr, 0, 0.75)], probe: alive });
    assert.strictEqual((await r.resolve("radiohead creep")).source, "archive");
    const lr2 = src("archive2", 5, { artist: "Radiohead", title: "Creep" });
    r = new Resolver({ full: [cand(src("ok", 5, {}))], lastResort: [cand(lr2)], probe: alive });
    await r.resolve("q");
    assert.strictEqual(lr2.calls, 0, "last resort untouched when a full source answers");
    r = new Resolver({ full: [cand(src("down", 5, undefined, "offline"))], lastResort: [cand(src("junk", 5, { artist: "x", title: "unrelated" }), 0, 0.75)], probe: alive });
    await assert.rejects(r.resolve("radiohead creep"), /No source could play "radiohead creep".*offline/);

    // nothing matches anywhere -> rejects
    r = new Resolver({ full: [cand(src("none", 5, undefined))], probe: alive });
    await assert.rejects(r.resolve("q"), /No source could play/);

    // circuit breaker: 3 failures in a row -> skipped until cool-off; a success resets the count
    let now = 0;
    const flaky = src("flaky", 1, undefined, "down"), steady = src("steady", 1, {});
    r = new Resolver({ full: [cand(flaky), cand(steady, 5000)], probe: alive, now: () => now, breaker: { failures: 3, coolOffMs: 1000 } });
    for (let i = 0; i < 3; i++) await r.resolve("q");
    assert.strictEqual(flaky.calls, 3);
    assert.deepStrictEqual(r.tripped(), ["flaky"]);
    await r.resolve("q");
    assert.strictEqual(flaky.calls, 3, "tripped source skipped");
    now = 1500; // cool-off over: tried again
    await r.resolve("q");
    assert.strictEqual(flaky.calls, 4);
    // when every source is tripped they are all tried anyway instead of failing outright
    r = new Resolver({ full: [cand(src("only", 1, undefined, "x"))], probe: alive, now: () => 0, breaker: { failures: 1, coolOffMs: 1e9 } });
    await assert.rejects(r.resolve("q"));
    await assert.rejects(r.resolve("q"), /No source could play/);

    // a hung source is cut off by the attempt timeout
    r = new Resolver({ full: [cand(src("hang", 5000, {}))], probe: alive, attemptTimeoutMs: 60 });
    t0 = Date.now();
    await assert.rejects(r.resolve("q"), /timeout/);
    assert.ok(Date.now() - t0 < 1000);

    // preview: first source that has one wins, errors and misses fall through, never throws
    r = new Resolver({
        full: [],
        previews: [cand(src("p1", 5, undefined, "x")), cand(src("p2", 5, undefined)), cand(src("p3", 5, { durationSec: 30 }))],
        probe: alive,
    });
    assert.strictEqual((await r.preview("q"))?.source, "p3");
    r = new Resolver({ full: [], previews: [cand(src("p1", 5, undefined, "x"))], probe: alive });
    assert.strictEqual(await r.preview("q"), undefined);

    console.log("resolver-check OK");
}

main().catch((e) => { console.error(e); process.exit(1); });
