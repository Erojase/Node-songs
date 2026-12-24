import assert from "assert";
import type { Track } from "../fetcher";
import { Queue } from "../queue";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Fake player: prepare takes `delay` ms (or rejects for labels starting with "bad"); playPrepared records and
// lets the test end the song by hand.
function fake(delay = 20) {
    const log = { prepared: [] as string[], played: [] as string[], finishes: [] as (() => void)[], active: 0, maxActive: 0 };
    let finish: (() => void) | undefined;
    let req = 0;
    const player = {
        async prepare(item: { keyword?: string; id?: string }): Promise<Track> {
            const label = item.keyword ?? item.id!;
            log.prepared.push(label);
            log.maxActive = Math.max(log.maxActive, ++log.active);
            await sleep(delay);
            log.active--;
            if (label.startsWith("bad")) throw new Error("no results");
            return { id: label, title: label, webUrl: "u/" + label };
        },
        // like the real Player: a newer play request makes an in-flight playQuery silently give up
        async playQuery(item: { keyword?: string; id?: string }, onFinish: () => void) {
            const mine = ++req;
            const track = await player.prepare(item);
            if (mine !== req) return;
            await player.playPrepared(track, onFinish);
        },
        async playPrepared(track: Track, onFinish: () => void) {
            req++;
            log.played.push(track.title);
            finish = onFinish;
            log.finishes.push(onFinish);
        },
        get currentTrack(): Track | undefined { return finish ? { id: "cur", title: "cur" } : undefined; },
    };
    return { player, log, end: () => finish?.() };
}

async function main() {
    // skipping to a song that is still being prepared uses playQuery (preview), not a silent wait
    {
        const f = fake(100);
        const viaQuery: string[] = [];
        const playQuery = f.player.playQuery;
        f.player.playQuery = (item, onFinish) => { viaQuery.push(item.keyword ?? item.id!); return playQuery(item, onFinish); };
        const q = new Queue(f.player, () => { }, () => { });
        q.add("a"); q.add("b");
        await sleep(150); // "a" plays, "b" is mid-prepare
        q.next();
        await sleep(250);
        assert.deepStrictEqual(viaQuery, ["a", "b"]);
        assert.deepStrictEqual(f.log.played, ["a", "b"]);
    }

    // add() starts the first song at once; the rest are prepared while it "plays", one at a time, in order
    let f = fake();
    let errors: string[] = [];
    let q = new Queue(f.player, () => { }, (m) => errors.push(m));
    q.add("a"); q.add("b"); q.add("c"); q.add("d"); q.add("e");
    await sleep(200);
    assert.deepStrictEqual(f.log.played, ["a"]);
    // look-ahead is 3: b, c, d prepared; e not yet
    assert.deepStrictEqual(f.log.prepared, ["a", "b", "c", "d"]);
    assert.strictEqual(f.log.maxActive, 1, "preparations are sequential");
    assert.deepStrictEqual(q.upcoming.map((i) => i.state), ["ready", "ready", "ready", "queued"]);

    // natural end advances; the window slides so e gets prepared
    f.end();
    await sleep(100);
    assert.deepStrictEqual(f.log.played, ["a", "b"]);
    assert.ok(f.log.prepared.includes("e"));
    assert.strictEqual(q.current?.label, "b");

    // skip
    assert.strictEqual(q.next(), true);
    await sleep(50);
    assert.deepStrictEqual(f.log.played, ["a", "b", "c"]);
    f.log.finishes[1](); // late finish of the skipped "b" must not advance
    await sleep(30);
    assert.deepStrictEqual(f.log.played, ["a", "b", "c"]);
    f.end(); // "c" ends -> d
    await sleep(50);
    assert.deepStrictEqual(f.log.played, ["a", "b", "c", "d"]);

    // remove / clear
    q = new Queue(f.player, () => { }, () => { });
    q.add("x"); q.add("y"); q.add("z");
    await sleep(100);
    q.remove(0);
    assert.deepStrictEqual(q.upcoming.map((i) => i.label), ["z"]);
    q.clear();
    assert.strictEqual(q.upcoming.length, 0);
    assert.strictEqual(q.next(), false, "nothing to skip to");

    // a failing item is reported and skipped, the queue keeps going
    f = fake(); errors = [];
    q = new Queue(f.player, () => { }, (m) => errors.push(m));
    q.add("ok1"); q.add("bad1"); q.add("ok2");
    await sleep(100);
    f.end(); // ok1 ends -> bad1 reached: error, skipped -> ok2 plays
    await sleep(100);
    assert.deepStrictEqual(f.log.played, ["ok1", "ok2"]);
    assert.strictEqual(errors.length, 1);
    assert.match(errors[0], /bad1: no results/);

    // playNow replaces the current song, keeps the rest; the replaced song's finish is ignored
    f = fake();
    q = new Queue(f.player, () => { }, () => { });
    q.add("one"); q.add("two");
    await sleep(100);
    q.playNow("now");
    await sleep(100);
    assert.strictEqual(q.current?.label, "now");
    f.log.finishes[0](); // late finish of the replaced "one": must be ignored
    await sleep(30);
    assert.strictEqual(q.current?.label, "now");
    assert.deepStrictEqual(f.log.played, ["one", "now"]);
    assert.deepStrictEqual(q.upcoming.map((i) => i.label), ["two"]);
    f.end(); // now ends -> two
    await sleep(50);
    assert.deepStrictEqual(f.log.played, ["one", "now", "two"]);

    // a song picked while the first is still preparing wins; the slow one never plays
    f = fake(80);
    q = new Queue(f.player, () => { }, () => { });
    q.add("slow");
    q.playNow("fast");
    await sleep(250);
    assert.deepStrictEqual(f.log.played, ["fast"]);

    // queue ends: current clears
    f = fake(5);
    q = new Queue(f.player, () => { }, () => { });
    q.add("only");
    await sleep(50);
    f.end();
    await sleep(20);
    assert.strictEqual(q.current, undefined);

    // offline: cached tracks replace the queue and play back to back without preparing (no network)
    f = fake();
    q = new Queue(f.player, () => { }, () => { });
    q.playCached([{ id: "1", title: "one" }, { id: "2", title: "two" }]);
    await sleep(20);
    f.end();
    await sleep(20);
    assert.deepStrictEqual(f.log.played, ["one", "two"]);
    assert.deepStrictEqual(f.log.prepared, []);

    console.log("queue-check OK");
}

main().catch((e) => { console.error(e); process.exit(1); });
