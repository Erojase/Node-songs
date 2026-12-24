import assert from "node:assert";
import fs from "fs";
import os from "os";
import path from "path";
import { Plays } from "../plays";

const file = path.join(os.tmpdir(), `plays-check-${process.pid}.json`);
const plays = new Plays(file);
const song = (id: string, durationSec: number) => ({ id, title: id, durationSec });
const listen = (id: string, from: number, to: number) => { for (let p = from; p <= to; p++) plays.tick(id, p); };
const counts = () => plays.list().map((t) => `${t.id}:${t.plays}`);

plays.start(song("a", 100));
listen("a", 1, 49);
plays.tick("a", 49);      // paused: same position
plays.tick("a", 99);      // seek forward
assert.deepStrictEqual(counts(), [], "under half, pause and seek do not count");
listen("a", 100, 100);
listen("a", 1, 100);      // same play, seeked back
assert.deepStrictEqual(counts(), ["a:1"], "half counts once per play");

plays.start(song("short", 20));
listen("short", 1, 20);
assert.deepStrictEqual(counts(), ["a:1"], "under 30s never counts");

plays.start(song("long", 3600));
listen("long", 1, 239);
listen("other", 240, 300); // another song's positions are ignored
assert.deepStrictEqual(counts(), ["a:1"]);
listen("long", 240, 240);
assert.deepStrictEqual(counts(), ["long:1", "a:1"], "4 minutes is enough; ties go to the most recent");

plays.start(song("a", 100));
listen("a", 1, 50);
assert.deepStrictEqual(counts(), ["a:2", "long:1"]);
assert.strictEqual(JSON.stringify(new Plays(file).list()), JSON.stringify(plays.list()), "survives a restart");
fs.rmSync(file);
console.log("plays-check ok");
process.exit(0);
