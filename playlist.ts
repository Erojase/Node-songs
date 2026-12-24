import path from "path";
import fs from "fs";
import { dataDir } from "./paths";
import type { Player } from "./player";

export interface IPlaylist{
    name: string;
    songs: ISong[]
}

export interface ISong{
    name: string,
    link: string | undefined
}

export function safeName(name: string): string {
    const n = typeof name === "string" ? name.trim().normalize("NFC") : "";
    if (!/^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_ \-]{0,63}$/u.test(n)) throw new Error("Invalid playlist name");
    return n;
}

// Windows device names, reserved even with an extension. Only new names are checked: old playlists stay usable.
function checkNewName(name: string): void {
    const n = safeName(name);
    if (/^(con|prn|aux|nul|(com|lpt)[1-9¹²³])$/i.test(n)) throw new Error(`Playlist "${n}" can't be created: Windows reserves that name`);
}

export function parseSongList(text: string): string[] {
    const seen = new Set<string>();
    return text.split(/\r?\n/).map((l) => l.trim())
        .filter((l) => l && !l.startsWith("#") && !seen.has(l.toLowerCase()) && !!seen.add(l.toLowerCase()));
}

export class Playlist {

    private readonly dir: string;

    private player: Player;

    constructor(player: Player, dir: string = path.join(dataDir, "playlists")) {
        this.dir = dir;
        fs.mkdirSync(this.dir, { recursive: true });
        this.player = player;
    }

    private file(name: string): string {
        const file = safeName(name) + ".json";
        // accents may be stored decomposed (a file copied from a Mac), which Windows sees as another name
        return path.join(this.dir, fs.readdirSync(this.dir).find((f) => f.normalize("NFC") === file) ?? file);
    }

    private load(name: string): IPlaylist {
        const corrupt = new Error(`Playlist "${name}" is corrupt`);
        let data: unknown;
        try {
            data = JSON.parse(fs.readFileSync(this.file(name), "utf-8"));
        } catch {
            throw corrupt;
        }
        if (!data || !Array.isArray((data as IPlaylist).songs)) throw corrupt;
        return data as IPlaylist;
    }

    // write-then-rename so a crash never leaves a half-written playlist
    private save(name: string, list: IPlaylist): void {
        const file = this.file(name);
        fs.writeFileSync(file + ".tmp", JSON.stringify(list));
        fs.renameSync(file + ".tmp", file);
    }

    public CreatePlaylist(name: string): boolean {
        const file = this.file(name);
        if (fs.existsSync(file)) return false;
        checkNewName(name);
        const playlist: IPlaylist = { name: safeName(name), songs: [] };
        this.save(name, playlist);
        return true;
    }

    public ListPlaylists(): string[] {
        return fs.readdirSync(this.dir)
            .filter((f) => f.endsWith(".json") && f.length > 5)
            .map((f) => f.slice(0, -5))
            .sort();
    }

    public async AddSong(playlistName: string, song: string, link?: string): Promise<boolean> {
        this.file(playlistName); // validate before any side effect
        this.CreatePlaylist(playlistName);
        const list = this.load(playlistName);
        if (list.songs.some((s) => s.name.toLowerCase() === song.toLowerCase())) return false;
        const url = link ?? await this.player.searchUrl(song);
        list.songs.push({ name: song, link: url });
        this.save(playlistName, list);
        return true;
    }

    public GetSongs(playlistName: string): ISong[] {
        return this.load(playlistName).songs;
    }

    public RemoveSong(playlistName: string, index: number): boolean {
        const list = this.load(playlistName);
        if (!Number.isInteger(index) || index < 0 || index >= list.songs.length) return false;
        list.songs.splice(index, 1);
        this.save(playlistName, list);
        return true;
    }

    public MoveSong(playlistName: string, from: number, to: number): boolean {
        const list = this.load(playlistName);
        const ok = (i: number) => Number.isInteger(i) && i >= 0 && i < list.songs.length;
        if (!ok(from) || !ok(to)) return false;
        list.songs.splice(to, 0, ...list.songs.splice(from, 1));
        this.save(playlistName, list);
        return true;
    }

    public RenamePlaylist(oldName: string, next: string): boolean {
        const from = this.file(oldName);
        const to = this.file(next);
        if (!fs.existsSync(from) || fs.existsSync(to)) return false;
        checkNewName(next);
        const list = this.load(oldName);
        list.name = safeName(next);
        this.save(next, list);
        fs.unlinkSync(from);
        return true;
    }

    public DeletePlaylist(name: string): boolean {
        const file = this.file(name);
        if (!fs.existsSync(file)) return false;
        fs.unlinkSync(file);
        return true;
    }

    public Shuffled(playlistName: string, rng: () => number = Math.random): ISong[] {
        const a = this.load(playlistName).songs.slice();
        for (let i = a.length - 1; i > 0; i--) {
            const j = Math.floor(rng() * (i + 1));
            [a[i], a[j]] = [a[j], a[i]];
        }
        return a;
    }

    public async ImportSongs(playlistName: string, songs: (string | ISong)[]):
        Promise<{ added: number; skipped: number; failed: { name: string; error: string }[] }> {
        const res = { added: 0, skipped: 0, failed: [] as { name: string; error: string }[] };
        for (const song of songs) {
            const { name, link } = typeof song === "string" ? { name: song, link: undefined } : song;
            try {
                if (await this.AddSong(playlistName, name, link)) res.added++; else res.skipped++;
            } catch (e) {
                res.failed.push({ name, error: e instanceof Error ? e.message : String(e) });
            }
        }
        return res;
    }

}
