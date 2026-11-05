import assert from "assert";
import { makeHandler, parseBinding, matches } from "../hotkeys";

const ev = (name: string | undefined, raw: string | undefined, state: "UP" | "DOWN" = "UP") =>
    ({ name, state, rawKey: raw ? { _nameRaw: raw, name: raw, standardName: name ?? "" } : undefined }) as any;
let t = 1000, n = 0;
const h = makeHandler(["CTRL+ALT+SPACE"], () => n++, 150, () => t);

h(ev("", "VK_MEDIA_PLAY_PAUSE"), {});                   // win media key
assert.equal(n, 1);
t += 50; h(ev("", "VK_MEDIA_PLAY_PAUSE"), {});           // double fire < 150ms
assert.equal(n, 1);
t += 200; h(ev("", "VK_MEDIA_PLAY_PAUSE", "DOWN"), {}); // DOWN ignored
assert.equal(n, 1);
h(ev("SPACE", "kVK_Space"), {});                         // space alone: no
assert.equal(n, 1);
h(ev("SPACE", "kVK_Space"), { "LEFT CTRL": true });      // missing ALT
assert.equal(n, 1);
h(ev("SPACE", "kVK_Space"), { "RIGHT CTRL": true, "LEFT ALT": true }); // chord
assert.equal(n, 2);
assert(matches(parseBinding("f8"), ev("F8", "kVK_F8")));
assert(!matches(parseBinding(""), ev("F8", "kVK_F8")));
console.log("hotkeys-check ok");
