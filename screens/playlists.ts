import fs from "fs";
import os from "os";
import path from "path";
import { parseLink } from "../links";
import { ISong, parseSongList, Playlist } from "../playlist";
import type { Queue } from "../queue";
import { PLAYLIST_MAX, youtubePlaylist } from "../sources/youtube-ytdlp";
import type { ScreenContext } from "./screen";

/** List widgets and search that Menu shares with this screen. */
export interface Pickers {
    select(title: string, source: string[] | (() => string[]), onEnter?: (i: number) => void, enterLabel?: string, start?: number): Promise<number | undefined>;
    pickSong(query: string): Promise<{ title: string; link: string } | undefined>;
    busy<T>(crumb: string, text: string, work: () => Promise<T>): Promise<T>;
}

export type YoutubePlaylistLoader = (url: string) => Promise<ISong[]>;

const numbered = (songs: ISong[]) => songs.map((s, i) => `${String(i + 1).padStart(2)}. ${s.name}`);

/** A typed or drag-and-dropped path: quoted, backslash-escaped or starting with ~. */
const filePath = (raw: string) => {
    const quoted = /^(['"])(.*)\1$/.exec(raw);
    const p = quoted ? quoted[2] : raw.replace(/\\(.)/g, "$1");
    return p === "~" || p.startsWith("~/") ? path.join(os.homedir(), p.slice(1)) : p;
};

export class PlaylistsScreen {

    constructor(private readonly ctx: ScreenContext, private readonly playlist: Playlist,
        private readonly queue: Queue, private readonly ui: Pickers,
        private readonly loadYoutubePlaylist: YoutubePlaylistLoader = youtubePlaylist) {}

    async run(): Promise<void> {
        const items: [string, () => Promise<void>][] = [
            ["List Playlists", () => this.listPlaylists()],
            ["Create Playlist", () => this.createPlaylist()],
            ["Play Playlist", () => this.playPlaylist()],
            ["Shuffle Play", () => this.playPlaylist(true)],
            ["Add Song", () => this.addSong()],
            ["Remove Song", () => this.removeSong()],
            ["Move Song", () => this.moveSong()],
            ["Import Song List", () => this.importSongs()],
            ["Rename Playlist", () => this.renamePlaylist()],
            ["Delete Playlist", () => this.deletePlaylist()],
        ];
        let i: number | undefined = 0;
        for (;;) {
            i = await this.ui.select("Playlist options", items.map(([label]) => label), undefined, "play", i);
            if (i === undefined) return;
            this.ctx.setToast();
            await items[i][1]();
        }
    }

    private async pickPlaylist(title: string): Promise<string | undefined> {
        const playlists = this.playlist.ListPlaylists();
        if (!playlists.length) {
            this.ctx.setToast("No playlists yet. Use Create Playlist first.", "error");
            return undefined;
        }
        const i = await this.ui.select(title, playlists);
        return i === undefined ? undefined : playlists[i];
    }

    private async listPlaylists() {
        const name = await this.pickPlaylist("Playlists");
        if (!name) return;
        const songs = this.playlist.GetSongs(name);
        await this.ui.select(`${name} · ${songs.length} songs`, numbered(songs),
            (i) => this.queue.playNow(songs[i].name, songs[i].link));
    }

    private async createPlaylist() {
        const name = await this.ctx.prompt("Name of the new playlist?");
        if (!name) return;
        this.ctx.setToast(this.playlist.CreatePlaylist(name) ? `Playlist "${name}" created` : `Playlist "${name}" already exists`);
    }

    private async playPlaylist(shuffle = false) {
        const name = await this.pickPlaylist(shuffle ? "Shuffle playlist" : "Play playlist");
        if (!name) return;
        const songs = shuffle ? this.playlist.Shuffled(name) : this.playlist.GetSongs(name);
        if (!songs.length) {
            this.ctx.setToast(`Playlist "${name}" is empty`, "error");
            return;
        }
        this.queue.clear();
        songs.forEach((song, i) => (i === 0 ? this.queue.playNow(song.name, song.link) : this.queue.add(song.name, song.link)));
        this.ctx.setToast(`${shuffle ? "Shuffling" : "Playing"} "${name}" (${songs.length} songs)`);
    }

    /** Put a song that is already known into a playlist the user picks. */
    async addSongTo(title: string, link?: string): Promise<void> {
        const name = await this.pickPlaylist("Select playlist");
        if (name) await this.save(name, title, link);
    }

    private async save(name: string, title: string, link?: string) {
        const added = await this.playlist.AddSong(name, title, link);
        this.ctx.setToast(added ? `"${title}" added to ${name}` : `"${title}" is already in ${name}`);
    }

    private async addSong() {
        const name = await this.pickPlaylist("Select playlist");
        if (!name) return;
        const query = await this.ctx.prompt(`Song to add to ${name}?`);
        if (!query) return;
        const song = await this.ui.pickSong(query);
        if (song) await this.save(name, song.title, song.link);
    }

    private async removeSong() {
        const name = await this.pickPlaylist("Remove from playlist");
        if (!name) return;
        const rows = () => numbered(this.playlist.GetSongs(name));
        await this.ui.select(`remove from ${name}`, rows, (i) => {
            const song = this.playlist.GetSongs(name)[i];
            if (this.playlist.RemoveSong(name, i)) this.ctx.setToast(`Removed "${song.name}"`);
        }, "remove");
    }

    private async moveSong() {
        const name = await this.pickPlaylist("Reorder playlist");
        if (!name) return;
        let at = 0;
        for (;;) { // stays open so several songs can be moved in one go
            const rows = numbered(this.playlist.GetSongs(name));
            const from = await this.ui.select(`${name}: move which song?`, rows, undefined, "choose", at);
            if (from === undefined) return;
            const to = await this.ui.select(`${name}: move song ${from + 1} to which position?`, rows, undefined, "choose", from);
            if (to !== undefined) this.playlist.MoveSong(name, from, to);
            at = to ?? from;
        }
    }

    private async importSongs() {
        const name = await this.pickPlaylist("Import into playlist");
        if (!name) return;
        const from = await this.ctx.prompt("YouTube playlist URL, or path of a text file with one song per line?");
        if (!from) return;
        const link = parseLink(from);
        if (link && !link.playlist) {
            this.ctx.setToast("Not a YouTube playlist link", "error");
            return;
        }
        const url = link?.playlist;
        const songs = url
            ? await this.ui.busy("importing", "Reading the playlist...", () => this.loadYoutubePlaylist(url))
            : parseSongList(fs.readFileSync(filePath(from), "utf-8"));
        if (!songs.length) {
            this.ctx.setToast(url ? "No videos in that playlist" : "No songs in that file", "error");
            return;
        }
        const { added, skipped, failed } = await this.ui.busy("importing", `Importing ${songs.length} songs into ${name}...`,
            () => this.playlist.ImportSongs(name, songs));
        const errors = failed.length ? `, ${failed.length} failed (${failed[0].name}: ${failed[0].error})` : "";
        const cut = url && songs.length === PLAYLIST_MAX ? ` (first ${PLAYLIST_MAX} videos only)` : "";
        this.ctx.setToast(`Imported ${added}, skipped ${skipped}${cut}${errors}`, failed.length ? "error" : "info");
    }

    private async renamePlaylist() {
        const name = await this.pickPlaylist("Rename playlist");
        if (!name) return;
        const next = await this.ctx.prompt(`New name for ${name}?`);
        if (!next) return;
        if (this.playlist.RenamePlaylist(name, next)) this.ctx.setToast(`Renamed "${name}" to "${next}"`);
        else this.ctx.setToast(`Playlist "${next}" already exists`, "error");
    }

    private async deletePlaylist() {
        const name = await this.pickPlaylist("Delete playlist");
        if (!name) return;
        // "No" comes first, so a repeated Enter never deletes
        if (await this.ui.select(`delete "${name}"?`, ["No, keep it", "Yes, delete it"]) !== 1) return;
        if (this.playlist.DeletePlaylist(name)) this.ctx.setToast(`Playlist "${name}" deleted`);
    }
}
