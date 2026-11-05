import assert from "assert";
import fs from "fs";
import os from "os";
import path from "path";
import { Playlist } from "../playlist";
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

    fs.writeFileSync(path.join(dir, "bad.json"), "{nope");
    await assert.rejects(p.AddSong("bad", "s"), /Playlist "bad" is corrupt/);

    assert.strictEqual(await p.AddSong("fresh", "S"), true);
    assert.ok(p.ListPlaylists().includes("fresh"));

    const failing = new Playlist({ searchUrl: async () => { throw new Error("boom"); } } as unknown as Player, dir);
    const snap = read("rock");
    await assert.rejects(failing.AddSong("rock", "other"), /boom/);
    assert.strictEqual(read("rock"), snap);

    fs.rmSync(root, { recursive: true });
    console.log("playlist-check OK");
})().catch((e) => { console.error(e); process.exit(1); });
