import assert from "assert";
import { PassThrough } from "stream";
import { Input } from "../input";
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
    const player = { state: PlayerState.Idle, volume: 50, position: 0, duration: 0 };
    void new Menu(player as any, {} as any, input, {} as any).run();
    await tick();

    await press("escape");
    assert.strictEqual(selected(), "Exit", "esc on main menu goes to Exit");

    await press("down"); // wraps to the first item
    while (selected() !== "Playlists") await press("down");
    await press("return");
    for (const label of ["List Playlists", "Create Playlist", "Play Playlist", "Add Song"]) assert.ok(frame.includes(label), label);
    await press("escape");
    assert.strictEqual(selected(), "Playlists", "esc leaves the submenu");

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
