import assert from "assert";
import { buildFrame, formatTime, makeTheme, nowPlayingLines, progressBar, stripAnsi, truncate, volumeMeter, width } from "../ui";

const plain = makeTheme({ NO_COLOR: "1" }, true);
const color = makeTheme({ COLORTERM: "truecolor" }, true);
const c256 = makeTheme({}, true);

// time
assert.strictEqual(formatTime(0), "00:00");
assert.strictEqual(formatTime(75.9), "01:15");
assert.strictEqual(formatTime(3725), "1:02:05");
assert.strictEqual(formatTime(-3), "00:00");
assert.strictEqual(formatTime(NaN), "00:00");

// progress bar: always exactly w cells, knob moves
for (const f of [0, 0.5, 1, 7, -1]) assert.strictEqual(width(progressBar(f, 20, plain)), 20);
assert.strictEqual(progressBar(0, 10, plain), "●─────────");
assert.strictEqual(progressBar(1, 10, plain), "━━━━━━━━━●");
assert.strictEqual(progressBar(0.5, 11, plain), "━━━━━●─────");
assert.strictEqual(progressBar(undefined, 10, plain), "─".repeat(10));

// truncation by display width
assert.strictEqual(truncate("hello", 5), "hello");
assert.strictEqual(truncate("hello world", 8), "hello w…");
assert.ok(width(truncate("日本語のタイトル", 7)) <= 7);
assert.ok(width(truncate("日本語のタイトル", 8)) <= 8);
assert.strictEqual(truncate("abc", 0), "");
assert.strictEqual(stripAnsi(truncate(color.accent("hello world"), 6)), "hello…");

// colour
assert.ok(!/\x1b/.test(plain.accent("x") + plain.dim("x") + plain.sel("x") + volumeMeter(50, plain)), "NO_COLOR has no escapes");
assert.ok(!/\x1b/.test(makeTheme({}, false).accent("x")), "non-tty has no escapes");
assert.ok(color.accent("x").includes("38;2;"));
assert.ok(c256.accent("x").includes("38;5;"));
assert.strictEqual(stripAnsi(color.accent("x")), "x");

// frame never exceeds cols, always rows lines
const long = "A very long song title that goes on and on 日本語のタイトル ".repeat(4);
for (const theme of [plain, color]) {
    for (const [cols, rows] of [[20, 8], [40, 10], [80, 24], [200, 50]]) {
        for (const mode of ["playing", "paused", "loading", "idle"] as const) {
            for (const duration of [undefined, 215, 7200]) {
                const out = buildFrame({
                    cols, rows, theme, crumb: "main",
                    body: Array.from({ length: 60 }, (_, i) => `row ${i} ${long}`),
                    toast: { text: long, kind: "error" },
                    bar: nowPlayingLines({ title: long, mode, position: 3700, duration, volume: 70, tick: 3 }, cols, theme),
                    help: long,
                });
                const lines = out.replace(/^\x1b\[H/, "").replace(/\x1b\[J$/, "").split("\n").map((l) => l.replace(/\x1b\[K$/, ""));
                assert.strictEqual(lines.length, rows);
                for (const l of lines) assert.ok(width(l) <= cols, `line too wide (${width(l)} > ${cols}): ${stripAnsi(l)}`);
            }
        }
    }
}

// now playing content
const [t1, t2] = nowPlayingLines({ title: "Song", mode: "playing", position: 65, duration: 200, volume: 40, tick: 0 }, 80, plain);
assert.ok(t1.includes("Song") && t1.includes("▶"));
assert.ok(t2.includes("01:05 / 03:20") && t2.includes("40%"));
const [, u2] = nowPlayingLines({ title: "Song", mode: "playing", position: 65, volume: 40, tick: 0 }, 80, plain);
assert.ok(u2.includes("01:05") && !u2.includes("/"));
console.log("ui-check OK");
