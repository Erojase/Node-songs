import assert from "assert";
import fs from "fs";
import os from "os";
import path from "path";
import type { Track } from "../fetcher";
import { Queue } from "../queue";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Fake player: prepare takes `delay` ms (or rejects for labels starting with "bad"); playPrepared records and
// lets the test end the song by hand.
function fake(delay = 20) {
    const log = { prepared: [] as string[], played: [] as string[], finishes: [] as (() => void)[], active: 0, maxActive: 0 };
    let finish: (() => void) | undefined;
    let req = 0;
    let current: Track | undefined;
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
            current = track;
            log.finishes.push(onFinish);
        },
        get currentTrack(): Track | undefined { return current; },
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

    // 3 start failures in a row stop the queue; the rest stays queued and next() resumes it
    f = fake(); errors = [];
    q = new Queue(f.player, () => { }, (m) => errors.push(m));
    q.add("bad1"); q.add("bad2"); q.add("bad3"); q.add("d"); q.add("e");
    await sleep(200);
    assert.strictEqual(q.current, undefined);
    assert.deepStrictEqual(q.upcoming.map((i) => i.label), ["d", "e"]);
    assert.deepStrictEqual(f.log.played, []);
    assert.strictEqual(errors.length, 3);
    assert.match(errors[2], /stopped after 3 failures.*bad3: no results/);
    assert.strictEqual(q.next(), true);
    await sleep(100);
    assert.deepStrictEqual(f.log.played, ["d"]);

    // songs the look-ahead already failed on are retried after the stop, not failed from the cached error
    f = fake(); errors = [];
    let offline = false;
    const online = f.player.prepare;
    f.player.prepare = async (item) => {
        if (offline) throw new Error("offline");
        return online(item);
    };
    q = new Queue(f.player, () => { }, (m) => errors.push(m));
    q.add("a");
    await sleep(50);
    offline = true;
    for (const label of ["b", "c", "d", "e"]) q.add(label);
    q.playNow("x"); // x, b, c fail; look-ahead had already failed on d too
    await sleep(100);
    assert.deepStrictEqual(q.upcoming.map((i) => i.state), ["queued", "queued"]);
    offline = false;
    q.next();
    await sleep(100);
    assert.deepStrictEqual(f.log.played, ["a", "d"]);

    // the song that kept playing through failed searches stays current, and its end still moves the queue on
    f = fake(5); errors = [];
    q = new Queue(f.player, () => { }, (m) => errors.push(m));
    q.add("a");
    await sleep(30);
    q.playNow("bad1");
    await sleep(30);
    assert.strictEqual(q.current?.label, "a");
    q.add("b"); // waits for "a" instead of cutting it off
    await sleep(30);
    assert.deepStrictEqual(f.log.played, ["a"]);
    q.clear();
    for (const label of ["bad3", "bad4", "c"]) q.add(label);
    q.playNow("bad2");
    await sleep(50);
    assert.match(errors.at(-1)!, /stopped after 3 failures/);
    assert.strictEqual(q.current?.label, "a");
    q.add("d");
    await sleep(30);
    assert.strictEqual(q.upcoming.at(-1)!.state, "queued", "nothing is prepared while stopped");
    f.end();
    await sleep(30);
    assert.deepStrictEqual(f.log.played, ["a", "c"]);
    // it ends while the failing search is still running: nothing is left to show
    q.clear();
    q.playNow("bad5");
    f.end();
    await sleep(30);
    assert.strictEqual(q.current, undefined);

    // a success in between resets the count
    f = fake(); errors = [];
    q = new Queue(f.player, () => { }, (m) => errors.push(m));
    for (const label of ["bad1", "bad2", "ok", "bad3", "bad4", "ok2"]) q.add(label);
    await sleep(150);
    f.end();
    await sleep(150);
    assert.deepStrictEqual(f.log.played, ["ok", "ok2"]);

    // a queue drained by failures does not count against the next song added
    f = fake(); errors = [];
    q = new Queue(f.player, () => { }, (m) => errors.push(m));
    q.add("bad1"); q.add("bad2");
    await sleep(100);
    q.add("bad3"); q.add("ok");
    await sleep(100);
    assert.deepStrictEqual(f.log.played, ["ok"]);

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

    // repeat all: ended and skipped songs go to the back, without being prepared again
    f = fake(5);
    q = new Queue(f.player, () => { }, () => { });
    q.cycleRepeat();
    assert.strictEqual(q.repeat, "all");
    q.add("a"); q.add("b");
    await sleep(50);
    f.end();
    await sleep(20);
    assert.strictEqual(q.next(), true);
    await sleep(20);
    f.end();
    await sleep(20);
    assert.deepStrictEqual(f.log.played, ["a", "b", "a", "b"]);
    assert.deepStrictEqual(f.log.prepared, ["a", "b"]);
    q.clear();
    assert.strictEqual(q.next(), true, "a lone song restarts");
    await sleep(20);
    assert.strictEqual(f.log.played.at(-1), "b");

    // repeat one: a natural end replays, next() moves on
    f = fake(5);
    q = new Queue(f.player, () => { }, () => { });
    q.cycleRepeat(); q.cycleRepeat();
    assert.strictEqual(q.repeat, "one");
    q.add("a"); q.add("b");
    await sleep(50);
    f.end();
    await sleep(20);
    q.next();
    await sleep(20);
    f.end();
    await sleep(20);
    assert.deepStrictEqual(f.log.played, ["a", "a", "b", "b"]);
    assert.strictEqual(q.next(), false, "nothing to skip to");

    // failing songs are not repeated, and the failure limit still stops the queue
    for (const presses of [1, 2]) {
        f = fake(5); errors = [];
        q = new Queue(f.player, () => { }, (m) => errors.push(m));
        for (let i = 0; i < presses; i++) q.cycleRepeat();
        for (const label of ["bad1", "bad2", "bad3", "d"]) q.add(label);
        await sleep(100);
        assert.strictEqual(q.current, undefined);
        assert.deepStrictEqual(q.upcoming.map((i) => i.label), ["d"]);
        assert.strictEqual(errors.length, 3);
    }

    // shuffle: reorders what is waiting, places later adds at random, keeps the picked offline song first
    f = fake(5);
    q = new Queue(f.player, () => { }, () => { }, () => 0);
    for (const label of ["a", "b", "c", "d"]) q.add(label);
    q.toggleShuffle();
    assert.deepStrictEqual(q.upcoming.map((i) => i.label), ["c", "d", "b"]);
    q.add("e");
    assert.deepStrictEqual(q.upcoming.map((i) => i.label), ["e", "c", "d", "b"]);
    q.playCached(["1", "2", "3"].map((id) => ({ id, title: id })));
    assert.strictEqual(q.current?.label, "1");
    assert.deepStrictEqual(q.upcoming.map((i) => i.label), ["3", "2"]);

    // the current and upcoming songs survive a restart; nothing starts until asked
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "queue-"));
    const file = path.join(dir, "temp", "queue.json");
    f = fake(5);
    q = new Queue(f.player, () => { }, () => { }, Math.random, file);
    q.add("a"); // nothing else queued: its track must be saved too
    await sleep(50);
    assert.strictEqual(JSON.parse(fs.readFileSync(file, "utf8"))[0].track.id, "a");
    q.add("b"); q.add("c", "https://youtube.com/watch?v=xyz");
    await sleep(50);
    f = fake(5);
    q = new Queue(f.player, () => { }, () => { }, Math.random, file);
    await sleep(30);
    assert.strictEqual(q.current, undefined);
    assert.deepStrictEqual(f.log.played, []);
    assert.deepStrictEqual(q.upcoming.map((i) => i.label), ["a", "b", "c"]);
    assert.strictEqual(q.upcoming[2].link, "https://youtube.com/watch?v=xyz");
    assert.strictEqual(q.next(), true);
    await sleep(50);
    assert.deepStrictEqual(f.log.played, ["a"]);
    assert.ok(!f.log.prepared.includes("a"), "a saved track is not searched again");
    // skipping past the end leaves nothing to restore
    while (q.next()) await sleep(20);
    f.end();
    await sleep(20);
    assert.strictEqual(new Queue(f.player, () => { }, () => { }, Math.random, file).upcoming.length, 0);
    // a damaged or hand-edited file is ignored entry by entry, never fatal
    for (const [text, labels] of [["not json", []], ['{"a":1}', []], ['[null,1,{"label":2},{"label":"ok","link":5,"track":{}}]', ["ok"]]] as const) {
        fs.writeFileSync(file, text);
        q = new Queue(f.player, () => { }, () => { }, Math.random, file);
        assert.deepStrictEqual(q.upcoming.map((i) => i.label), labels);
        assert.ok(q.upcoming.every((i) => i.link === undefined && i.track === undefined && i.state === "queued"));
    }
    fs.rmSync(dir, { recursive: true, force: true });

    // radio: one lookup when the queue runs out, without songs already heard
    f = fake();
    errors = [];
    let on = false, lookups = 0;
    const song = (id: string, name = id) => ({ name, link: `https://www.youtube.com/watch?v=${id}` });
    let mix = async () => [song("seed"), song("old"), song("other", "Heard (Official Video)"), song("new1"), song("new1"), song("new2")];
    q = new Queue(f.player, () => { }, (m) => errors.push(m));
    q.radio = { on: () => on, related: () => (lookups++, mix()), heard: () => [{ id: "old", title: "x" }, { id: "y", title: "heard" }] };
    q.add("seed");
    await sleep(50);
    assert.strictEqual(q.next(), false, "off by default: nothing to skip to");
    on = true;
    f.end();
    await sleep(100);
    assert.strictEqual(lookups, 1);
    assert.strictEqual(q.current?.label, "new1");
    assert.deepStrictEqual(q.upcoming.map((i) => i.label), ["new2"]);

    // skipping the last song looks up once; the song stays until the result, even if pressed twice
    q.clear();
    mix = async () => { await sleep(30); return [song("new3")]; };
    assert.strictEqual(q.next(), true);
    q.next();
    assert.strictEqual(q.current?.label, "new1");
    await sleep(100);
    assert.strictEqual(lookups, 2);
    assert.strictEqual(q.current?.label, "new3");

    // a song picked during the lookup wins over its result
    f.end();
    q.add("mine");
    await sleep(100);
    assert.strictEqual(q.current?.label, "mine");
    assert.strictEqual(q.upcoming.length, 0);

    // a failed lookup is reported once and not retried; also when the song ends during a skip's lookup
    mix = async () => { await sleep(30); throw new Error("offline"); };
    lookups = 0;
    q.next();
    f.end();
    await sleep(100);
    assert.strictEqual(lookups, 1);
    assert.strictEqual(q.current, undefined);
    assert.deepStrictEqual(errors, ["radio: offline"]);

    console.log("queue-check OK");
}

main().catch((e) => { console.error(e); process.exit(1); });
