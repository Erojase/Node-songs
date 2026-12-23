import assert from "node:assert";
import { dispatch, snapshot } from "../platform/nowplaying";

const calls: string[] = [];
const player = {
    state: 2, position: 12, duration: 200,
    currentTrack: { id: "a", title: "Song", artist: "Band" },
    play_pause: () => calls.push("toggle"),
    pause: () => calls.push("pause"),
    resume: () => calls.push("resume"),
    seek: (s: number) => calls.push(`seek ${s}`),
};

assert.deepStrictEqual(snapshot(player), { state: "playing", title: "Song", artist: "Band", duration: 200, position: 12 });
assert.strictEqual(snapshot({ ...player, state: 1 }).state, "paused");
assert.deepStrictEqual(snapshot({ ...player, state: 0 }), { state: "stopped" });
assert.deepStrictEqual(snapshot({ ...player, currentTrack: undefined }), { state: "stopped" });

for (const line of ["play", "pause", "toggle", "next", "seek 42.5", "seek junk", "bogus", ""])
    dispatch(line, player, () => calls.push("next"));
assert.deepStrictEqual(calls, ["resume", "pause", "toggle", "next", "seek 42.5"]);

console.log("nowplaying ok");
