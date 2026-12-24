import assert from "assert";
import fs from "fs";
import os from "os";
import path from "path";
import type { Track } from "../fetcher";
import { History } from "../history";
import { Queue } from "../queue";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "history-check-"));
const file = path.join(dir, "history.json");

async function main() {
    // newest first, one entry per song, survives a restart; short-lived stream fields are not stored
    let h = new History(file, 3);
    assert.deepStrictEqual(h.list(), []);
    h.add({ id: "aaaaaaaaaaa", title: "A", artist: "x", streamUrl: "http://dies", streamHeaders: { a: "b" }, partial: true });
    h.add({ id: "audius-1", title: "B", source: "audius", query: "b song" });
    h.add({ id: "aaaaaaaaaaa", title: "A" });
    assert.deepStrictEqual(h.list().map((t) => t.title), ["A", "B"]);
    h = new History(file, 3);
    assert.deepStrictEqual(h.list().map((t) => t.title), ["A", "B"]);
    assert.ok(!fs.readFileSync(file, "utf8").match(/streamUrl|streamHeaders|partial/));
    // a YouTube entry keeps a page URL, so it can be downloaded again after the cache drops it
    assert.strictEqual(h.list()[0].webUrl, "https://www.youtube.com/watch?v=aaaaaaaaaaa");
    assert.strictEqual(h.list()[1].webUrl, undefined);
    h.add({ id: "c", title: "C" });
    h.add({ id: "d", title: "D" });
    assert.deepStrictEqual(h.list().map((t) => t.title), ["D", "C", "A"], "capped");

    // a broken file is an empty history
    for (const bad of ["{oops", "{}", '[null,{"id":1}]']) {
        fs.writeFileSync(file, bad);
        assert.deepStrictEqual(new History(file).list(), [], bad);
    }

    // the queue reports songs that actually started, not failed or replaced ones
    const played: string[] = [];
    const prepared: string[] = [];
    let current: Track | undefined;
    const player = {
        prepare: async (): Promise<Track> => { throw new Error("unused"); },
        async playQuery(item: { keyword?: string; id?: string }) {
            prepared.push(item.keyword!);
            await sleep(10);
            if (item.keyword === "bad") throw new Error("no results");
            current = { id: item.keyword!, title: item.keyword! };
        },
        async playPrepared(track: Track) { played.push(track.title); current = track; },
        get currentTrack() { return current; },
    };
    const started: string[] = [];
    const q = new Queue(player, () => { }, () => { });
    q.onPlayed = (t) => started.push(t.title);
    q.playNow("replaced");
    q.playNow("a");
    await sleep(40);
    q.playNow("bad");
    await sleep(40);
    assert.deepStrictEqual(started, ["a"]);

    // a known track is played as is, never searched again, and the upcoming songs stay
    q.add("later");
    await sleep(40);
    q.add("queued");
    prepared.length = 0;
    q.playNow("Old", undefined, { id: "audius-1", title: "Old" });
    await sleep(40);
    assert.deepStrictEqual(played, ["Old"]);
    assert.ok(!prepared.includes("Old"));
    assert.strictEqual(started.at(-1), "Old");

    fs.rmSync(dir, { recursive: true });
    console.log("history-check OK");
}

main().catch((e) => { console.error(e); process.exit(1); });
