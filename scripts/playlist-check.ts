import assert from "assert";
import fs from "fs";
import os from "os";
import path from "path";
import { Playlist, parseSongList } from "../playlist";
import type { Player } from "../player";

(async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "pl-"));
    const dir = path.join(root, "pls");
    const player = { searchUrl: async (k: string) => "https://x/" + k } as unknown as Player;
    const p = new Playlist(player, dir);
    const read = (n: string) => fs.readFileSync(path.join(dir, n + ".json"), "utf-8");
    const snapshot = () => fs.readdirSync(root).concat(fs.readdirSync(dir)).sort();

    assert.strictEqual(p.CreatePlaylist("rock"), true);
    assert.strictEqual(p.CreatePlaylist("rock"), false);
    fs.writeFileSync(path.join(dir, ".DS_Store"), "x");
    fs.writeFileSync(path.join(dir, "notes.txt"), "x");
    assert.deepStrictEqual(p.ListPlaylists(), ["rock"]);

    assert.strictEqual(await p.AddSong("rock", "Song A"), true);
    assert.strictEqual(await p.AddSong("rock", "song a"), false);
    assert.strictEqual(JSON.parse(read("rock")).songs.length, 1);

    const before = snapshot();
    for (const bad of ["../x", "a/b", "", undefined as unknown as string]) {
        assert.throws(() => p.CreatePlaylist(bad), /Invalid playlist name/);
        await assert.rejects(p.AddSong(bad, "s"), /Invalid playlist name/);
    }
    assert.deepStrictEqual(snapshot(), before);

    for (const bad of ["a.b", "a:b", "\u0301a", "\u{1F3B5}", "x".repeat(65)]) assert.throws(() => p.CreatePlaylist(bad), /Invalid playlist name/);

    // accents work, and both ways of storing them are the same playlist
    const nfc = "Canci\u00f3n espa\u00f1ola", nfd = nfc.normalize("NFD");
    assert.strictEqual(p.CreatePlaylist(nfd), true);
    assert.strictEqual(p.CreatePlaylist(nfc), false);
    assert.ok(p.ListPlaylists().some((n) => n === nfc));
    fs.renameSync(path.join(dir, nfc + ".json"), path.join(dir, nfd + ".json")); // as copied from an old Mac disk
    assert.strictEqual(await p.AddSong(nfc, "s"), true);
    assert.strictEqual(p.GetSongs(nfd).length, 1);
    assert.strictEqual(fs.readdirSync(dir).filter((f) => f.normalize("NFC") === nfc + ".json").length, 1);
    assert.strictEqual(p.DeletePlaylist(nfc), true);
    for (const ok of ["\u6b4c\u66f2", "\u041c\u0443\u0437\u044b\u043a\u0430"]) {
        assert.strictEqual(p.CreatePlaylist(ok), true);
        assert.strictEqual(p.DeletePlaylist(ok), true);
    }

    // Windows device names cannot be created, but one from before still opens
    for (const bad of ["CON", "nul", "com1"]) assert.throws(() => p.CreatePlaylist(bad), /Windows reserves/);
    fs.writeFileSync(path.join(dir, "aux.json"), JSON.stringify({ name: "aux", songs: [] }));
    assert.strictEqual(await p.AddSong("aux", "s"), true);
    assert.throws(() => p.RenamePlaylist("aux", "prn"), /Windows reserves/);
    assert.strictEqual(p.DeletePlaylist("aux"), true);

    fs.writeFileSync(path.join(dir, "bad.json"), "{nope");
    await assert.rejects(p.AddSong("bad", "s"), /Playlist "bad" is corrupt/);

    assert.strictEqual(await p.AddSong("fresh", "S"), true);
    assert.ok(p.ListPlaylists().includes("fresh"));

    const failing = new Playlist({ searchUrl: async () => { throw new Error("boom"); } } as unknown as Player, dir);
    const snap = read("rock");
    await assert.rejects(failing.AddSong("rock", "other"), /boom/);
    assert.strictEqual(read("rock"), snap);

    // new methods
    const titles = (n: string) => p.GetSongs(n).map((s) => s.name).join(",");
    for (const s of ["B", "C", "D"]) await p.AddSong("rock", s);
    assert.strictEqual(titles("rock"), "Song A,B,C,D");
    for (const [f, t] of [[-1, 0], [0, 4], [1.5, 0], [NaN, 0]]) assert.strictEqual(p.MoveSong("rock", f, t), false);
    for (const i of [-1, 4, 0.5]) assert.strictEqual(p.RemoveSong("rock", i), false);
    assert.strictEqual(titles("rock"), "Song A,B,C,D");
    assert.strictEqual(p.MoveSong("rock", 0, 2), true);
    assert.strictEqual(titles("rock"), "B,C,Song A,D");
    assert.strictEqual(p.RemoveSong("rock", 1), true);
    assert.strictEqual(titles("rock"), "B,Song A,D");
    assert.ok(!fs.readdirSync(dir).some((f) => f.endsWith(".tmp")));

    const order = read("rock");
    const seq = [0.9, 0.1]; let k = 0;
    const rng = () => seq[k++ % 2];
    const a1 = p.Shuffled("rock", rng).map((s) => s.name);
    k = 0;
    assert.deepStrictEqual(p.Shuffled("rock", rng).map((s) => s.name), a1);
    assert.deepStrictEqual([...a1].sort(), ["B", "D", "Song A"]);
    assert.strictEqual(read("rock"), order);
    assert.strictEqual(p.Shuffled("rock").length, 3);

    assert.strictEqual(p.RenamePlaylist("rock", "fresh"), false);
    assert.strictEqual(p.RenamePlaylist("nope", "zzz"), false);
    for (const bad of ["../x", "a/b"]) {
        assert.throws(() => p.RenamePlaylist("rock", bad), /Invalid playlist name/);
        assert.throws(() => p.RenamePlaylist(bad, "zzz"), /Invalid playlist name/);
        assert.throws(() => p.DeletePlaylist(bad), /Invalid playlist name/);
    }
    assert.strictEqual(p.RenamePlaylist("rock", "metal"), true);
    assert.strictEqual(JSON.parse(read("metal")).name, "metal");
    assert.ok(!p.ListPlaylists().includes("rock"));
    assert.strictEqual(titles("metal"), "B,Song A,D");
    assert.strictEqual(p.DeletePlaylist("metal"), true);
    assert.strictEqual(p.DeletePlaylist("metal"), false);

    assert.deepStrictEqual(parseSongList(" a \n\n# c\nA\nb\r\n"), ["a", "b"]);
    const flaky = new Playlist({ searchUrl: async (k: string) => { if (k === "bad") throw new Error("nope"); return "u"; } } as unknown as Player, dir);
    const r = await flaky.ImportSongs("imp", ["x", "bad", "y", "x"]);
    assert.deepStrictEqual(r, { added: 2, skipped: 1, failed: [{ name: "bad", error: "nope" }] });
    assert.strictEqual(flaky.GetSongs("imp").length, 2);
    assert.ok(!fs.readdirSync(dir).some((f) => f.endsWith(".tmp")));

    fs.rmSync(root, { recursive: true });
    console.log("playlist-check OK");
})().catch((e) => { console.error(e); process.exit(1); });
