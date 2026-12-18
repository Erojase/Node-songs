import assert from "assert";
import { Input } from "../input";

// push() is private: feed keys directly, no TTY needed
const feed = (i: Input, keys: [string, string][]) => keys.forEach(([name, ch]) => (i as any).push({ name, ch }));

(async () => {
    const i = new Input();
    // typed fast, before getWord is waiting: nothing may be dropped; named keys and backspace must not leak into text
    feed(i, [["h", "h"], ["i", "i"], ["left", ""], ["backspace", ""], ["o", "o"], ["space", " "], ["A", "A"], ["return", ""]]);
    assert.strictEqual(await i.getWord(), "ho A");

    feed(i, [["x", "x"], ["escape", ""]]);
    assert.strictEqual(await i.getWord(), "", "escape cancels");

    const pending = i.getKey(); // waiter registered first, key arrives later
    feed(i, [["up", ""]]);
    assert.strictEqual((await pending).name, "up");
    console.log("\ninput-check OK");
})().catch((e) => { console.error(e); process.exit(1); });
