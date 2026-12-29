import assert from "assert";
import fs from "fs";
import os from "os";
import path from "path";
import { PassThrough } from "stream";
import { execFile } from "child_process";
import { Input } from "../input";
import { History } from "../history";
import { LyricsClient } from "../lyrics";
import { Menu } from "../menu";
import { PlayerState } from "../player";
import { Playlist } from "../playlist";
import { parseYoutubePlaylistOutput } from "../sources/youtube-ytdlp";

// capture frames instead of drawing them
let frame = "";
const realWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = ((s: string) => { frame = String(s).replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, ""); return true; }) as typeof process.stdout.write;

const tick = () => new Promise((r) => setImmediate(r));
const selected = () => frame.match(/▸ (.+?)(?: {2}|\s*$)/m)?.[1].trim();

(async () => {
    const nodeChildStdoutWorks = await new Promise<boolean>((resolve) => {
        execFile(process.execPath, ["-e", "process.stdout.write('ok')"], (err, stdout) => resolve(!err && stdout === "ok"));
    });
    const playlistEntries = [
        { id: "aaaaaaaaaaa", title: "One\u001b" },
        { id: "bbbbbbbbbbb", title: "[Private video]" },
        { id: "../../etc", title: "bad id" },
        { id: "ccccccccccc", title: "Two" },
    ];
    const playlistOutput = [...playlistEntries.map((e) => JSON.stringify(e)), "not json", "null", ""].join("\n");
    assert.deepStrictEqual(parseYoutubePlaylistOutput(playlistOutput), [
        { name: "One", link: "https://www.youtube.com/watch?v=aaaaaaaaaaa" },
        { name: "Two", link: "https://www.youtube.com/watch?v=ccccccccccc" },
    ]);
    const input = new Input();
    const press = async (name: string) => { (input as any).push({ name, ch: "" }); await tick(); };
    const player = { state: PlayerState.Idle, volume: 50, position: 0, duration: 0, currentTrack: undefined as any,
        playQuery: async () => {}, prepare: async () => ({ id: "x", title: "x" }), searchUrl: async (k: string) => `u:${k}`,
        lookup: async (url: string) => ({ id: url.slice(-11), title: "Linked\x1b[2J song" }) };
    const values: any = { cacheSizeMb: 500, cacheAgeDays: 30, streamTtlHours: 1, progressive: false, volume: 50 };
    const settings = { get: (k: string) => values[k], set: (k: string, v: unknown) => { values[k] = v; } };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "menu-check-"));
    const playlists = new Playlist(player as any, dir);
    const history = new History(path.join(os.tmpdir(), `menu-check-history-${process.pid}.json`));
    const menu = new Menu(player as any, playlists, input, settings as any, history, undefined, undefined,
        nodeChildStdoutWorks ? undefined : async () => parseYoutubePlaylistOutput(playlistOutput));
    void menu.run();
    await tick();

    await press("escape");
    assert.strictEqual(selected(), "Exit", "esc on main menu goes to Exit");

    await press("down"); // wraps to the first item
    while (selected() !== "Playlists") await press("down");
    await press("return");
    for (const label of ["List Playlists", "Create Playlist", "Play Playlist", "Shuffle Play", "Add Song", "Remove Song",
        "Move Song", "Import Song List", "Rename Playlist", "Delete Playlist"]) assert.ok(frame.includes(label), label);

    let answer = "";
    input.getWord = async () => answer;
    const open = async (label: string) => {
        await press("home");
        while (selected() !== label) await press("down");
        await press("return");
    };
    const songs = (name: string) => playlists.GetSongs(name).map((s) => s.name).join();
    playlists.CreatePlaylist("mix");

    // import: a quoted path, as a terminal drag-and-drop may give it
    const list = path.join(dir, "my songs.txt");
    fs.writeFileSync(list, "a\nb\nc\n");
    answer = `'${list}'`;
    await open("Import Song List");
    await press("return");
    await tick();
    assert.strictEqual(songs("mix"), "a,b,c");
    assert.ok(frame.includes("Imported 3, skipped 0"), "import result is shown");

    // a pasted video link is added without a search; a playlist URL is imported through (a fake) yt-dlp
    playlists.CreatePlaylist("links");
    answer = "https://youtu.be/dQw4w9WgXcQ?si=x";
    await open("Add Song");
    for (const k of ["return"]) await press(k); // "links" sorts first
    await tick();
    assert.deepStrictEqual(playlists.GetSongs("links"), [{ name: "Linked [2J song", link: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" }]);

    const fake = path.join(dir, "fake-yt-dlp.js");
    fs.writeFileSync(fake, `process.stdout.write(${JSON.stringify(playlistOutput)});\n`);
    if (nodeChildStdoutWorks) process.env.YTDLP_BIN = fake;
    answer = "https://www.youtube.com/playlist?list=PL123";
    await open("Import Song List");
    await press("return");
    for (let i = 0; i < 200 && !frame.includes("Imported"); i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(frame.includes("Imported 2, skipped 0"), "playlist import result is shown");
    assert.deepStrictEqual(playlists.GetSongs("links").slice(1), [
        { name: "One", link: "https://www.youtube.com/watch?v=aaaaaaaaaaa" },
        { name: "Two", link: "https://www.youtube.com/watch?v=ccccccccccc" },
    ]);
    playlists.DeletePlaylist("links");

    await open("Move Song");
    for (const k of ["return", "return", "end", "return", "escape"]) await press(k);
    assert.strictEqual(songs("mix"), "b,c,a");

    await open("Remove Song");
    for (const k of ["return", "down", "return", "escape"]) await press(k);
    assert.strictEqual(songs("mix"), "b,a");

    await open("Shuffle Play");
    await press("return");
    assert.ok(frame.includes('Shuffling "mix" (2 songs)'), "shuffle play");

    answer = "best";
    await open("Rename Playlist");
    await press("return");
    assert.deepStrictEqual(playlists.ListPlaylists(), ["best"]);

    // delete needs an explicit yes; the default and esc keep the playlist
    await open("Delete Playlist");
    await press("return");
    await press("return");
    assert.deepStrictEqual(playlists.ListPlaylists(), ["best"]);
    await open("Delete Playlist");
    await press("return");
    await press("escape");
    assert.deepStrictEqual(playlists.ListPlaylists(), ["best"]);
    await open("Delete Playlist");
    for (const k of ["return", "down", "return"]) await press(k);
    assert.deepStrictEqual(playlists.ListPlaylists(), []);
    fs.rmSync(dir, { recursive: true });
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

    // history: empty, then add a played song to a playlist, then play it again
    const openHistory = async () => {
        while (selected() !== "History") await press("down");
        await press("return");
    };
    await openHistory();
    assert.ok(frame.includes("(empty)"), "empty history");
    await press("escape");
    history.add({ id: "audius-1", title: "Old Song", artist: "Band", source: "audius" });
    history.add({ id: "aaaaaaaaaaa", title: "New Song" });
    fs.mkdirSync(dir);
    playlists.CreatePlaylist("kept");
    await openHistory();
    assert.ok(frame.indexOf("New Song") < frame.indexOf("Old Song · Band"), "newest first");
    for (const k of ["return", "down", "return", "return"]) await press(k);
    await tick();
    assert.deepStrictEqual(playlists.GetSongs("kept"), [{ name: "New Song", link: "https://www.youtube.com/watch?v=aaaaaaaaaaa" }]);
    // not a YouTube song: the playlist link comes from a search by title
    for (const k of ["down", "return", "down", "return", "return"]) await press(k);
    await tick();
    assert.deepStrictEqual(playlists.GetSongs("kept")[1], { name: "Old Song", link: "u:Old Song" });
    let replayed = "";
    let finish = () => {};
    (player as any).playPrepared = async (t: any, onFinish: () => void) => { replayed = t.id; finish = onFinish; };
    for (const k of ["return", "return"]) await press(k);
    await tick();
    assert.strictEqual(replayed, "audius-1", "play again");
    // natural end with nothing queued: the player keeps its last track, the bar must not
    player.currentTrack = { id: "audius-1", title: "Old Song" };
    (menu as any).queue.clear(); // imported songs are still lined up
    finish();
    assert.ok(frame.includes("Nothing playing") && !frame.includes("loading"), "bar is idle after the last song");
    await press("escape");
    assert.strictEqual(selected(), "History", "esc leaves history");
    fs.rmSync(dir, { recursive: true });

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
