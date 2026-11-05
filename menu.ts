import { Input } from "./input";
import { KEYS } from "./keys";
import { Player, PlayerState } from "./player";
import { Playlist } from "./playlist";

export class Menu {

    private nowPlaying = "";
    private status = "";
    private redraw: (() => void) | undefined; // set only while the main menu waits for a key

    private readonly options: [string, () => Promise<void>][] = [
        ["Play Song", () => this.playSong()],
        ["Volume", () => this.volume()],
        ["List Playlists", () => this.listPlaylists()],
        ["Create Playlist", () => this.createPlaylist()],
        ["Play Playlist", () => this.playPlaylist()],
        ["Add Song", () => this.addSong()],
        ["Exit", async () => { console.clear(); process.exit(); }],
    ];

    constructor(private player: Player, private playlist: Playlist, private input: Input) { }

    /** Repaint the main menu (player state changed, background error, ...). No-op inside sub-screens. */
    public refresh() {
        this.redraw?.();
    }

    public async run() {
        let cursor = 0;
        for (;;) {
            this.redraw = () => this.render(cursor);
            this.render(cursor);
            const { name } = await this.input.getKey();
            this.redraw = undefined;
            switch (name) {
                case KEYS.LEFT:
                    cursor = Math.max(0, cursor - 1);
                    break;
                case KEYS.RIGHT:
                    cursor = Math.min(this.options.length - 1, cursor + 1);
                    break;
                case KEYS.ENTER:
                    this.status = "";
                    try {
                        await this.options[cursor][1]();
                    } catch (e) {
                        this.status = `Error: ${(e as Error).message}`;
                    }
                    break;
            }
        }
    }

    private render(cursor: number) {
        console.clear();
        const title = "Music I Guess";
        const dashes = "-".repeat(Math.max(0, Math.floor(((process.stdout.columns ?? 80) / 2) - (4 + title.length))));
        process.stdout.write(`<${dashes} ${title} ${dashes}>\n\n`);
        process.stdout.write(this.options.map(([label], i) => (i === cursor ? `> ${label}` : label)).join("   "));

        if (this.nowPlaying) {
            const state = this.player.state === PlayerState.Paused ? " [paused]"
                : this.player.state === PlayerState.Idle ? " [loading...]" : "";
            process.stdout.write(`\n\n\nNow playing: ${this.nowPlaying}${state}`);
        }
        if (this.status) process.stdout.write(`\n\n${this.status}`);
    }

    private async prompt(label: string): Promise<string> {
        console.clear();
        process.stdout.write(label);
        return this.input.getWord();
    }

    /** Vertical list. Returns the chosen index, or undefined on escape / empty list. */
    private async select(title: string, items: string[]): Promise<number | undefined> {
        if (!items.length) return undefined;
        let cursor = 0;
        for (;;) {
            console.clear();
            process.stdout.write(`<------------------ ${title} ------------------>\n`);
            items.forEach((item, i) => process.stdout.write(`${i === cursor ? "> " : ""}${item}\n`));
            switch ((await this.input.getKey()).name) {
                case KEYS.UP:
                    cursor = Math.max(0, cursor - 1);
                    break;
                case KEYS.DOWN:
                    cursor = Math.min(items.length - 1, cursor + 1);
                    break;
                case KEYS.ENTER:
                    return cursor;
                case KEYS.ESCAPE:
                    return undefined;
            }
        }
    }

    private async pickPlaylist(title: string): Promise<string | undefined> {
        const playlists = this.playlist.ListPlaylists();
        if (!playlists.length) {
            this.status = "No playlists yet. Use Create Playlist first.";
            return undefined;
        }
        const i = await this.select(title, playlists);
        return i === undefined ? undefined : playlists[i];
    }

    private async playSong() {
        const song = await this.prompt("Enter the name of the song: ");
        if (!song) return;
        this.start(song, this.player.searchAndPlay(song, () => this.finished()));
    }

    // Tracks one in-flight start; a newer song replacing it makes its error irrelevant.
    private start(label: string, started: Promise<void>) {
        this.nowPlaying = label;
        started.catch((e: Error) => {
            if (this.nowPlaying !== label) return;
            this.nowPlaying = "";
            this.status = `Error: ${e.message}`;
            this.refresh();
        });
    }

    private finished() {
        this.nowPlaying = "";
        this.refresh();
    }

    private async volume() {
        for (;;) {
            const v = this.player.volume;
            console.clear();
            process.stdout.write(`Volume  <${"|".repeat(v / 10)}${" ".repeat(10 - v / 10)}> ${v}%\n`);
            process.stdout.write("left/right to change (applies from the next song), enter to go back\n");
            switch ((await this.input.getKey()).name) {
                case KEYS.LEFT:
                    this.player.volume = Math.max(0, v - 10);
                    break;
                case KEYS.RIGHT:
                    this.player.volume = Math.min(100, v + 10);
                    break;
                case KEYS.ENTER:
                case KEYS.ESCAPE:
                    return;
            }
        }
    }

    private async listPlaylists() {
        const name = await this.pickPlaylist("Playlists");
        if (!name) return;
        const songs = this.playlist.GetSongs(name);
        console.clear();
        process.stdout.write(`${name} (${songs.length} songs)\n\n${songs.map((s, i) => `${i + 1}. ${s.name}`).join("\n")}\n\nPress any key...`);
        await this.input.getKey();
    }

    private async createPlaylist() {
        const name = await this.prompt("Name of the new playlist: ");
        if (!name) return;
        this.status = this.playlist.CreatePlaylist(name) ? `Playlist "${name}" created` : `Playlist "${name}" already exists`;
    }

    private async playPlaylist() {
        const name = await this.pickPlaylist("Play playlist");
        if (!name) return;
        const songs = this.playlist.GetSongs(name);
        if (!songs.length) {
            this.status = `Playlist "${name}" is empty`;
            return;
        }
        const playAt = (i: number) => {
            if (i >= songs.length) return this.finished();
            const next = () => playAt(i + 1);
            const { name: label, link } = songs[i];
            const id = link?.split("v=")[1];
            this.start(label, id ? this.player.playId(id, next) : this.player.searchAndPlay(label, next));
        };
        playAt(0);
    }

    private async addSong() {
        const name = await this.pickPlaylist("Select playlist");
        if (!name) return;
        const song = await this.prompt("Enter the name of the song: ");
        if (!song) return;
        this.status = `Adding "${song}"...`;
        process.stdout.write(this.status);
        this.status = (await this.playlist.AddSong(name, song)) ? `"${song}" added to ${name}` : `"${song}" is already in ${name}`;
    }
}
