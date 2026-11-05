import path from "path";
import fs from "fs";
import { appDir } from "./paths";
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
    const n = typeof name === "string" ? name.trim() : "";
    if (!/^[\w][\w \-]{0,63}$/.test(n)) throw new Error("Invalid playlist name");
    return n;
}

export class Playlist {

    private readonly dir: string;

    private player: Player;

    constructor(player: Player, dir: string = path.join(appDir, "playlists")) {
        this.dir = dir;
        fs.mkdirSync(this.dir, { recursive: true });
        this.player = player;
    }

    private file(name: string): string {
        return path.join(this.dir, safeName(name) + ".json");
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

    public CreatePlaylist(name: string): boolean {
        const file = this.file(name);
        if (fs.existsSync(file)) return false;
        const playlist: IPlaylist = { name: safeName(name), songs: [] };
        fs.writeFileSync(file, JSON.stringify(playlist));
        return true;
    }

    public ListPlaylists(): string[] {
        return fs.readdirSync(this.dir)
            .filter((f) => f.endsWith(".json") && f.length > 5)
            .map((f) => f.slice(0, -5))
            .sort();
    }

    public async AddSong(playlistName: string, song: string): Promise<boolean> {
        const file = this.file(playlistName); // validate before any side effect
        this.CreatePlaylist(playlistName);
        const list = this.load(playlistName);
        if (list.songs.some((s) => s.name.toLowerCase() === song.toLowerCase())) return false;
        const url = await this.player.searchUrl(song);
        list.songs.push({ name: song, link: url });
        fs.writeFileSync(file, JSON.stringify(list));
        return true;
    }

    public GetSongs(playlistName: string): ISong[] {
        return this.load(playlistName).songs;
    }

}
