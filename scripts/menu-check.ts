import assert from "assert";
import { PassThrough } from "stream";
import { Input } from "../input";
import { LyricsClient } from "../lyrics";
import { Menu } from "../menu";
import { PlayerState } from "../player";

// capture frames instead of drawing them
let frame = "";
const realWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = ((s: string) => { frame = String(s).replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, ""); return true; }) as typeof process.stdout.write;

const tick = () => new Promise((r) => setImmediate(r));
const selected = () => frame.match(/▸ (.+?)(?: {2}|\s*$)/m)?.[1].trim();

(async () => {
    const input = new Input();
    const press = async (name: string) => { (input as any).push({ name, ch: "" }); await tick(); };
    const player = { state: PlayerState.Idle, volume: 50, position: 0, duration: 0, currentTrack: undefined as any };
    const values: any = { cacheSizeMb: 500, cacheAgeDays: 30, streamTtlHours: 1, progressive: false, volume: 50 };
    const settings = { get: (k: string) => values[k], set: (k: string, v: unknown) => { values[k] = v; } };
    const menu = new Menu(player as any, {} as any, input, settings as any);
    void menu.run();
    await tick();

    await press("escape");
    assert.strictEqual(selected(), "Exit", "esc on main menu goes to Exit");

    await press("down"); // wraps to the first item
    while (selected() !== "Playlists") await press("down");
    await press("return");
    for (const label of ["List Playlists", "Create Playlist", "Play Playlist", "Add Song"]) assert.ok(frame.includes(label), label);
    await press("escape");
    assert.strictEqual(selected(), "Playlists", "esc leaves the submenu");

    for (const ch of ["-", "-", "+"]) { (input as any).push({ name: "", ch }); await tick(); }
    assert.strictEqual(values.volume, player.volume, "+/- saves the volume");
    assert.ok(player.volume < 50);

    // settings screen: edit a number, reject a bad one, toggle a boolean
    while (selected() !== "Settings") await press("down");
    await press("return");
    assert.ok(frame.includes("Audio cache cap"), "settings screen opens");
    let typed = "42";
    input.getWord = async () => typed;
    await press("return");
    assert.strictEqual(values.cacheSizeMb, 42);
    typed = "-1";
    await press("return");
    assert.strictEqual(values.cacheSizeMb, 42);
    assert.ok(frame.includes("Invalid: enter a whole number"), "bad number is rejected");
    for (let i = 0; i < 3; i++) await press("down");
    await press("return");
    assert.strictEqual(values.progressive, true);
    await press("escape");
    assert.strictEqual(selected(), "Settings", "esc leaves settings");

    // lyrics screen: no track, then the track changes, then pick a match (no network)
    const candidate = (trackName: string) => ({ score: 0.5, record: { trackName, artistName: "A", plainLyrics: `words of ${trackName}` } });
    LyricsClient.prototype.lookup = async () => [candidate("One"), candidate("Two")] as any;
    while (selected() !== "Lyrics") await press("up");
    await press("return");
    assert.ok(frame.includes("No resolved track details"), "lyrics screen without a track");
    player.currentTrack = { id: "x", title: "Song X" };
    menu.refresh();
    await tick();
    assert.ok(frame.includes("Choose a match"), "refresh follows the track change");
    await press("down");
    await press("return");
    assert.ok(frame.includes("words of Two"), "chosen match is shown");
    await press("escape");
    assert.strictEqual(selected(), "Lyrics", "esc leaves lyrics");

    // a lone Esc must not wait for readline's default 500ms
    const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => {} });
    Object.defineProperty(process, "stdin", { value: stdin });
    const tty = new Input();
    tty.init();
    const start = Date.now();
    stdin.write("\x1b");
    assert.strictEqual((await tty.getKey()).name, "escape");
    assert.ok(Date.now() - start < 300, `esc took ${Date.now() - start}ms`);

    process.stdout.write = realWrite;
    console.log("menu-check OK");
    process.exit(0);
})().catch((e) => { process.stdout.write = realWrite; console.error(e); process.exit(1); });
