import assert from "assert";
import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { createEngine, type EngineEvent, type EnginePlayer } from "../engine-core";
import type { Track } from "../fetcher";
import { PlayerState } from "../player";
import { Playlist } from "../playlist";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const root = path.join(__dirname, "..");

// Like the fake in queue-check: labels starting with "bad" reject.
function fake(): EnginePlayer {
    let current: Track | undefined;
    const player = {
        state: PlayerState.Idle,
        volume: 100,
        position: 0,
        duration: undefined as number | undefined,
        async prepare(item: { keyword?: string; id?: string }): Promise<Track> {
            const label = item.keyword ?? item.id!;
            await sleep(5);
            if (label.startsWith("bad")) throw new Error("no results");
            return { id: label, title: label, webUrl: "u/" + label };
        },
        async playQuery(item: { keyword?: string; id?: string }, onFinish: () => void) {
            await player.playPrepared(await player.prepare(item), onFinish);
        },
        async playPrepared(track: Track, _onFinish: () => void) {
            current = track;
            player.state = PlayerState.Playing;
        },
        play_pause() { player.state = player.state === PlayerState.Playing ? PlayerState.Paused : PlayerState.Playing; },
        seek(seconds: number) { player.position = seconds; },
        get currentTrack(): Track | undefined { return current; },
    };
    return player;
}

async function main() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "soundbound-engine-"));
    const events: EngineEvent[] = [];
    const player = fake();
    // a slow search, so that two adds overlap
    const playlists = new Playlist({ searchUrl: async () => { await sleep(20); return undefined; } } as any, path.join(dir, "playlists"));
    let savedVolume: unknown;
    const engine = createEngine({ player, playlists, send: (e) => events.push(e), settings: { set: (_k, v) => { savedVolume = v; } } });

    const run = async (command: object | string) => {
        events.length = 0;
        await engine.handle(typeof command === "string" ? command : JSON.stringify(command));
        await sleep(40);
    };
    const state = () => events.filter((e) => e.event === "state").at(-1) as Extract<EngineEvent, { event: "state" }>;
    const errors = () => events.filter((e) => e.event === "error").map((e) => (e as { message: string }).message);
    const lists = () => (events.filter((e) => e.event === "playlists").at(-1) as Extract<EngineEvent, { event: "playlists" }>).playlists;

    await run({ cmd: "play", query: "song a" });
    assert.strictEqual(state().current!.label, "song a");
    assert.strictEqual(state().current!.title, "song a");
    assert.strictEqual(state().current!.link, "u/song a");
    assert.strictEqual(state().playback, "playing");
    assert.deepStrictEqual(errors(), []);

    await run({ cmd: "play", query: "bad song" });
    assert.ok(errors().some((m) => m.includes("bad song")));
    // the first song never stopped, so it is still the current one and can be paused
    assert.strictEqual(state().current?.title, "song a");
    assert.strictEqual(state().playback, "playing");
    await run({ cmd: "toggle" });
    assert.strictEqual(state().playback, "paused");
    assert.strictEqual(state().current?.title, "song a");
    await run({ cmd: "play", query: "song b" });
    assert.strictEqual(state().current!.label, "song b");

    await run({ cmd: "enqueue", query: "song c" });
    await run({ cmd: "enqueue", query: "song d" });
    for (const index of [-1, 2, 0.5, "0"]) {
        await run({ cmd: "remove", index });
        assert.strictEqual(errors().length, 1, `remove ${index}`);
    }
    await run({ cmd: "remove", index: 0 });
    assert.deepStrictEqual(state().upcoming.map((i) => i.label), ["song d"]);
    await run({ cmd: "next" });
    assert.strictEqual(state().current!.label, "song d");
    await run({ cmd: "next" });
    assert.strictEqual(errors().length, 1);

    await run({ cmd: "toggle" });
    assert.strictEqual(state().playback, "paused");
    await run({ cmd: "seek", seconds: 30 });
    assert.strictEqual(state().position, 30);
    await run({ cmd: "volume", value: 140 });
    assert.strictEqual(state().volume, 100);
    await run({ cmd: "volume", value: 20 });
    assert.strictEqual(state().volume, 20);
    assert.strictEqual(savedVolume, 20);

    for (const bad of ["not json", "null", { cmd: "nope" }, { cmd: "play", query: "   " },
        { cmd: "playlist.create", name: "../x" }, { cmd: "seek", seconds: "1" }, { cmd: "volume" }]) {
        await run(bad); // handle() must not reject
        assert.strictEqual(events.length, 1, JSON.stringify(bad));
        assert.strictEqual(errors().length, 1, JSON.stringify(bad));
    }

    await run({ cmd: "playlist.create", name: "mix" });
    assert.deepStrictEqual(lists(), [{ name: "mix", songs: [] }]);
    await run({ cmd: "playlist.create", name: "mix" });
    assert.strictEqual(errors().length, 1);
    await run({ cmd: "playlist.add", name: "mix", song: "first", link: "https://www.youtube.com/watch?v=one" });
    await Promise.all(["second", "third"].map((song) => engine.handle(JSON.stringify({ cmd: "playlist.add", name: "mix", song }))));
    assert.deepStrictEqual(playlists.GetSongs("mix").map((s) => s.name), ["first", "second", "third"]);
    await run({ cmd: "playlist.removeSong", name: "mix", index: 2 });
    assert.deepStrictEqual(lists()[0].songs.map((s) => s.name), ["first", "second"]);

    await run({ cmd: "playlist.play", name: "mix" });
    assert.strictEqual(state().current!.label, "first");
    assert.deepStrictEqual(state().upcoming.map((i) => i.label), ["second"]);

    await run({ cmd: "playlist.delete", name: "mix" });
    assert.deepStrictEqual(lists(), []);

    await entryPoint(dir);
    fs.rmSync(dir, { recursive: true, force: true });
    console.log("engine-check ok");
    process.exit(0);
}

// The real entry point: protocol lines only on stdout, clean exit when stdin closes.
async function entryPoint(dir: string) {
    const child = spawn(process.execPath, ["--import", "tsx", path.join(root, "engine.ts")],
        { cwd: root, env: { ...process.env, SOUNDBOUND_DATA_DIR: dir }, stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    const spoke = new Promise<void>((resolve) => child.stdout.on("data", (d) => { out += d; resolve(); }));
    const exited = new Promise<number | null>((resolve) => child.on("exit", resolve));
    const timer = setTimeout(() => child.kill("SIGKILL"), 20000);
    child.stdin.write('{"cmd":"playlists"}\n');
    await Promise.race([spoke, exited]);
    const closed = Date.now();
    child.stdin.end();
    assert.strictEqual(await exited, 0);
    clearTimeout(timer);
    assert.ok(Date.now() - closed < 5000, "exit took too long");
    const lines = out.split("\n").filter(Boolean);
    assert.ok(lines.length > 0);
    for (const line of lines) assert.ok(JSON.parse(line).event, line);
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
