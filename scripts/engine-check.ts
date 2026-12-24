import assert from "assert";
import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { createEngine, type EngineEvent, type EnginePlayer } from "../engine-core";
import type { Track } from "../fetcher";
import { LyricsClient } from "../lyrics";
import { PlayerState } from "../player";
import { Playlist } from "../playlist";
import type { SearchResult } from "../sources/types";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const root = path.join(__dirname, "..");

// Like the fake in queue-check: labels starting with "bad" reject.
const prepared: { keyword?: string; id?: string }[] = [];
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
            prepared.push(item);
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
        async lookup(url: string): Promise<Track> {
            if (url.endsWith("gone_gone_1")) throw new Error("yt-dlp failed: gone");
            return { id: "x", title: "Linked\nsong", artist: "Someone", durationSec: 61, webUrl: url };
        },
        get currentTrack(): Track | undefined { return current; },
        cachedTracks: (): Track[] => [{ id: "one", title: "Apple" }, { id: "two", title: "Banana", artist: "Band" }],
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
    const searches: string[] = [];
    const search = async (query: string): Promise<SearchResult[]> => {
        searches.push(query);
        if (query.startsWith("slow")) await sleep(20);
        if (query.endsWith("none")) return [];
        if (query.endsWith("down")) throw new Error("offline");
        return [{ id: "aaaaaaaaaaa", title: `${query} (Official Video)`, artist: "Band", durationSec: 200 }, { id: "bbbbbbbbbbb", title: "live" }];
    };
    // LRCLIB knows one record per song, named like it; "slow" ones answer late and "down" ones fail
    let lyricsCalls = 0;
    const lyrics = new LyricsClient({ fetcher: async (input, init) => {
        lyricsCalls++;
        const title = new URL(String(input)).searchParams.get("q")!;
        if (title.startsWith("slow")) await new Promise((r) => { setTimeout(r, 20); init!.signal!.addEventListener("abort", r); });
        if (title.startsWith("down")) throw new Error("offline");
        const record = { id: 1, trackName: title, artistName: "Band" };
        return Response.json(title.startsWith("unknown") ? []
            : title.startsWith("plain") ? [{ ...record, plainLyrics: "one\n\ntwo\n" }]
            : title.startsWith("instr") ? [{ ...record, instrumental: true }]
            : [{ ...record, syncedLyrics: "[00:01.50]hello\n[00:04.00]world" }]);
    } });
    let wanted: string[] = [];
    const covers = { want: (link?: string | null) => { if (link && !wanted.includes(link)) wanted.push(link); } };
    const saved = { cacheSizeMb: 500, cacheAgeDays: 30, streamTtlHours: 1, progressive: false, volume: 100, radio: false };
    const settings = {
        set: (k: string, v: unknown) => { Object.assign(saved, { [k]: v }); if (k === "volume") savedVolume = v as number; },
        snapshot: () => ({ ...saved }),
    };
    const engine = createEngine({ player, playlists, search, lyrics, covers, send: (e) => events.push(e), settings });

    const run = async (command: object | string) => {
        events.length = 0;
        await engine.handle(typeof command === "string" ? command : JSON.stringify(command));
        await sleep(40);
    };
    const state = () => events.filter((e) => e.event === "state").at(-1) as Extract<EngineEvent, { event: "state" }>;
    const errors = () => events.filter((e) => e.event === "error").map((e) => (e as { message: string }).message);
    const lists = () => (events.filter((e) => e.event === "playlists").at(-1) as Extract<EngineEvent, { event: "playlists" }>).playlists;

    await run({ cmd: "settings.set", key: "radio", value: true });
    await run({ cmd: "settings.set", key: "cacheSizeMb", value: 0 });
    assert.deepStrictEqual(events.filter((e) => e.event === "settings"), [{ event: "settings", ...saved }]);
    assert.deepStrictEqual([saved.radio, saved.cacheSizeMb], [true, 0]);
    for (const [key, value] of [["cacheSizeMb", -1], ["cacheAgeDays", 1.5], ["radio", "yes"], ["volume", 1], ["nope", 1]]) {
        await run({ cmd: "settings.set", key, value });
        assert.strictEqual(errors().length, 1, `set ${key}`);
    }

    await run({ cmd: "settings.set", key: "radio", value: false });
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

    for (const bad of ["not json", "null", { cmd: "nope" }, { cmd: "play", query: "   " }, { cmd: "search", query: " " }, { cmd: "lyrics" },
        { cmd: "playlist.create", name: "../x" }, { cmd: "seek", seconds: "1" }, { cmd: "volume" }]) {
        await run(bad); // handle() must not reject
        assert.strictEqual(events.length, 1, JSON.stringify(bad));
        assert.strictEqual(errors().length, 1, JSON.stringify(bad));
    }

    const watch = "https://www.youtube.com/watch?v=";
    await run({ cmd: "search", query: "abba" });
    assert.deepStrictEqual(events, [{ event: "results", query: "abba", results: [
        { title: "abba (Official Video)", artist: "Band", durationSec: 200, link: watch + "aaaaaaaaaaa" },
        { title: "live", artist: null, durationSec: null, link: watch + "bbbbbbbbbbb" },
    ] }]);
    // a failed search names its query, so the GUI knows which error ends "Searching…"
    await run({ cmd: "search", query: "none" });
    assert.deepStrictEqual(events, [{ event: "error", message: 'No results for "none"', query: "none" }]);
    await run({ cmd: "search", query: "down" });
    assert.deepStrictEqual(events, [{ event: "error", message: 'Could not search for "down" (offline)', query: "down" }]);

    // a slow search holds nothing up, and says nothing once a newer one started
    for (const slow of ["slow", "slow none", "slow down"]) {
        events.length = 0;
        const old = engine.handle(JSON.stringify({ cmd: "search", query: slow }));
        await engine.handle('{"cmd":"volume","value":30}');
        assert.strictEqual(state().volume, 30);
        await engine.handle('{"cmd":"search","query":"new"}');
        await old;
        assert.deepStrictEqual(events.filter((e) => e.event !== "state").map((e) => "query" in e && e.query), ["new"], slow);
    }

    searches.length = 0;
    await run({ cmd: "search", query: "youtu.be/ccccccccccc?t=5" });
    assert.deepStrictEqual(events, [{ event: "results", query: "youtu.be/ccccccccccc?t=5", results: [
        { title: "Linked song", artist: "Someone", durationSec: 61, link: watch + "ccccccccccc" },
    ] }]);
    for (const [query, message] of [
        ["https://www.youtube.com/playlist?list=PL123", "That is a playlist link. Paste the link of one song"],
        ["https://example.com/x", "Only YouTube links are supported"],
        ["youtu.be/gone_gone_1", "Could not open that link (yt-dlp failed: gone)"],
    ]) {
        await run({ cmd: "search", query });
        assert.deepStrictEqual(events, [{ event: "error", message, query }]);
    }
    assert.deepStrictEqual(searches, []);

    await run({ cmd: "play", query: "chosen", link: watch + "ddddddddddd" });
    assert.strictEqual(state().current!.label, "chosen");
    assert.strictEqual(state().current!.link, watch + "ddddddddddd");
    await run({ cmd: "enqueue", query: "queued", link: watch + "eeeeeeeeeee" });
    assert.deepStrictEqual(state().upcoming.map((i) => i.label), ["queued"]);
    assert.deepStrictEqual(prepared.slice(-2), [{ id: "ddddddddddd" }, { id: "eeeeeeeeeee" }]);

    // covers: the current song first, then the queue; a song searched by name has one once it is found
    wanted = [];
    await run({ cmd: "enqueue", query: "by name" });
    assert.deepStrictEqual(state().upcoming.map((i) => i.link), [watch + "eeeeeeeeeee", "u/by name"]);
    assert.deepStrictEqual(wanted, [watch + "ddddddddddd", watch + "eeeeeeeeeee", "u/by name"]);
    wanted = [];
    await run({ cmd: "search", query: "abba" });
    assert.deepStrictEqual(wanted, [watch + "aaaaaaaaaaa", watch + "bbbbbbbbbbb"]);
    for (const link of ["https://example.com/?v=x", " ", 5]) {
        await run({ cmd: "enqueue", query: "x", link });
        assert.strictEqual(errors().length, 1, `link ${link}`);
        assert.strictEqual(events.length, 1);
    }

    // lyrics: nothing is fetched until the GUI opens them, then they follow the song
    const shown = () => events.filter((e) => e.event === "lyrics") as Extract<EngineEvent, { event: "lyrics" }>[];
    const synced = (title: string) => ({ event: "lyrics", status: "ready", title, artist: "Band", lines: [{ time: 1.5, text: "hello" }, { time: 4, text: "world" }] });
    await run({ cmd: "play", query: "song a" });
    assert.strictEqual(lyricsCalls, 0);
    await run({ cmd: "lyrics", open: true });
    assert.deepStrictEqual(events, [{ event: "lyrics", status: "loading" }, synced("song a")]);
    await run({ cmd: "toggle" });
    assert.deepStrictEqual(shown(), [], "only a new song looks them up again");
    await run({ cmd: "play", query: "plain" });
    assert.deepStrictEqual(shown().map((e) => e.status), ["waiting", "loading", "ready"]);
    assert.deepStrictEqual(shown().at(-1), { event: "lyrics", status: "ready", title: "plain", artist: "Band",
        lines: [{ time: null, text: "one" }, { time: null, text: "" }, { time: null, text: "two" }] });
    await run({ cmd: "play", query: "instrumental" });
    assert.deepStrictEqual(shown().at(-1), { event: "lyrics", status: "ready", title: "instrumental", artist: "Band", lines: [] });
    await run({ cmd: "play", query: "unknown" });
    assert.deepStrictEqual(shown().at(-1), { event: "lyrics", status: "missing" });
    await run({ cmd: "play", query: "down" });
    assert.deepStrictEqual(shown().at(-1), { event: "lyrics", status: "failed", message: "offline" });
    assert.deepStrictEqual(errors(), []);
    await run({ cmd: "lyrics", open: true }); // try again
    assert.deepStrictEqual(shown().map((e) => e.status), ["loading", "failed"]);

    // the answer for the previous song never arrives
    events.length = 0;
    await engine.handle('{"cmd":"play","query":"slow song"}');
    await sleep(10);
    assert.strictEqual(shown().at(-1)!.status, "loading");
    await run({ cmd: "play", query: "song b" });
    await sleep(20);
    assert.deepStrictEqual(shown().filter((e) => e.status === "ready" || e.status === "failed"), [synced("song b")]);
    await run({ cmd: "play", query: "slow song" });
    await run({ cmd: "play", query: "song b" });
    const calls = lyricsCalls;
    await run({ cmd: "lyrics", open: true });
    assert.deepStrictEqual(shown().at(-1), synced("song b"));
    assert.strictEqual(lyricsCalls, calls, "kept for the session");
    await run({ cmd: "lyrics", open: false });
    await run({ cmd: "play", query: "song c" });
    assert.deepStrictEqual([shown(), lyricsCalls], [[], calls]);

    await run({ cmd: "playlist.create", name: "mix" });
    assert.deepStrictEqual(lists(), [{ name: "mix", songs: [] }]);
    await run({ cmd: "playlist.create", name: "mix" });
    assert.strictEqual(errors().length, 1);
    await run({ cmd: "playlist.add", name: "mix", song: "first", link: "https://www.youtube.com/watch?v=one" });
    await Promise.all(["second", "third"].map((song) => engine.handle(JSON.stringify({ cmd: "playlist.add", name: "mix", song }))));
    assert.deepStrictEqual(playlists.GetSongs("mix").map((s) => s.name), ["first", "second", "third"]);
    await run({ cmd: "playlist.removeSong", name: "mix", index: 2 });
    assert.deepStrictEqual(lists()[0].songs.map((s) => s.name), ["first", "second"]);

    // a list of playlists shows one cover each; the rest wait until the playlist is opened
    for (const [song, video] of [["third", "33333333333"], ["fourth", "44444444444"]]) await run({ cmd: "playlist.add", name: "mix", song, link: watch + video });
    wanted = [];
    await run({ cmd: "playlists" });
    assert.deepStrictEqual(wanted, [watch + "one"]);
    await run({ cmd: "playlist.covers", name: "mix" });
    assert.deepStrictEqual(wanted, [watch + "one", watch + "33333333333", watch + "44444444444"]);
    assert.deepStrictEqual(events, []);
    for (const index of [3, 2]) await run({ cmd: "playlist.removeSong", name: "mix", index });

    await run({ cmd: "playlist.play", name: "mix" });
    assert.strictEqual(state().current!.label, "first");
    assert.deepStrictEqual(state().upcoming.map((i) => i.label), ["second"]);

    await run({ cmd: "playlist.delete", name: "mix" });
    assert.deepStrictEqual(lists(), []);

    await entryPoint(dir);
    // repeat, shuffle, and the lists the app keeps itself
    await run({ cmd: "repeat" });
    assert.strictEqual(state().repeat, "all");
    await run({ cmd: "shuffle" });
    assert.strictEqual(state().shuffle, true);
    await run({ cmd: "shuffle" });
    const library = () => ((events as EngineEvent[]).filter((e) => e.event === "library").at(-1) as Extract<EngineEvent, { event: "library" }>).songs;
    await run({ cmd: "library", kind: "offline" });
    assert.deepStrictEqual(library().map((s) => [s.name, s.artist]), [["Apple", null], ["Banana", "Band"]]);
    await run({ cmd: "library.play", kind: "offline", id: "two" });
    assert.strictEqual(state().current!.title, "Banana");
    await run({ cmd: "library.play", kind: "offline" });
    assert.strictEqual(state().current!.title, "Apple");
    assert.deepStrictEqual(state().upcoming.map((i) => i.label), ["Banana"]);
    for (const bad of [{ cmd: "library", kind: "nope" }, { cmd: "library.play", kind: "history" }, { cmd: "library.play", kind: "offline", id: "gone" }]) {
        await run(bad);
        assert.strictEqual(errors().length, 1, JSON.stringify(bad));
    }

    // rename, move and import
    await run({ cmd: "playlist.create", name: "old" });
    const file = path.join(dir, "songs.txt");
    fs.writeFileSync(file, "# comment\nalpha\nbeta\nAlpha\n");
    await run({ cmd: "playlist.import", name: "old", from: file });
    await sleep(200);
    assert.deepStrictEqual((events as EngineEvent[]).filter((e) => e.event === "import").at(-1),
        { event: "import", name: "old", done: 2, total: 2, added: 2, skipped: 0, failed: 0, finished: true });
    await run({ cmd: "playlist.move", name: "old", from: 1, to: 0 });
    assert.deepStrictEqual(lists().find((l) => l.name === "old")!.songs.map((s) => s.name), ["beta", "alpha"]);
    await run({ cmd: "playlist.move", name: "old", from: 0, to: 9 });
    assert.strictEqual(errors().length, 1);
    await run({ cmd: "playlist.rename", name: "old", to: "new" });
    assert.ok(lists().some((l) => l.name === "new") && !lists().some((l) => l.name === "old"));
    await run({ cmd: "playlist.import", name: "new", from: "https://www.youtube.com/watch?v=aaaaaaaaaaa" });
    assert.strictEqual(errors().length, 1, "a song link is not a playlist");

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
