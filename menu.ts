import { Input, Key } from "./input";
import { KEYS } from "./keys";
import { Player, PlayerState } from "./player";
import { Playlist } from "./playlist";
import { Queue } from "./queue";
import type { Track } from "./fetcher";
import { bodyRows, buildFrame, helpLine, makeTheme, NowInfo, nowPlayingLines, spinner, truncate } from "./ui";
import type { Settings } from "./settings";
import { LyricsScreen } from "./screens/lyrics";
import { Help, Screen, SEEK, ScreenContext } from "./screens/screen";
import { SettingsScreen } from "./screens/settings";
import { searchYoutube } from "./sources";

const STATE_GLYPH = { queued: "·", preparing: "downloading…", ready: "✓ ready", failed: "✗ failed" } as const;

const VOL_STEP = 5;
const ALT_ON = "\x1b[?1049h\x1b[?25l";
const ALT_OFF = "\x1b[?25h\x1b[?1049l";

export class Menu {

    private readonly theme = makeTheme();
    private toast: { text: string; kind: "info" | "error" } | undefined;
    private toastTimer: NodeJS.Timeout | undefined;
    private screen: Screen | undefined;     // what refresh()/the ticker repaint
    private ticker: NodeJS.Timeout | undefined;
    private active = false;
    private readonly queue: Queue;
    private readonly lyrics: LyricsScreen;
    private readonly settingsScreen: SettingsScreen;

    private readonly options: [string, string, () => Promise<void>][] = [
        ["Play Song", "search YouTube, pick a result, play it", () => this.playSong()],
        ["Lyrics", "show synced lyrics for the current song", () => this.lyrics.run()],
        ["Add to Queue", "line songs up; they download while others play", () => this.addToQueue()],
        ["Queue", "see and edit what plays next", () => this.viewQueue()],
        ["Playlists", "list, create, play, add songs", () => this.showPlaylistMenu()],
        ["Offline", "play downloaded songs, no internet needed", () => this.playOffline()],
        ["Settings", "cache cap, TTL, and playback options", () => this.settingsScreen.run()],
        ["Exit", "leave Soundbound", async () => this.quit()],
    ];

    constructor(private player: Player, private playlist: Playlist, private input: Input, settings: Settings) {
        this.queue = new Queue(player, () => this.paint(), (msg) => this.setToast(`Error: ${msg}`, "error"));
        const ctx: ScreenContext = {
            theme: this.theme,
            player,
            show: (screen) => this.show(screen),
            paint: () => this.paint(),
            key: () => this.key(),
            seek: (delta) => this.seek(delta),
            prompt: (label) => this.prompt(label),
            setToast: (text, kind) => this.setToast(text, kind),
        };
        this.lyrics = new LyricsScreen(ctx);
        this.settingsScreen = new SettingsScreen(ctx, settings);
    }

    private get nowPlaying(): string {
        const cur = this.queue.current;
        return cur?.track?.title ?? this.player.currentTrack?.title ?? cur?.label ?? "";
    }

    /** Skip to the next queued song (`n` key and the OS media controls). */
    public next() {
        if (!this.queue.next()) this.setToast("Nothing queued after this song");
    }

    /** Repaint the current screen (player state changed, background error, ...). */
    public refresh() {
        this.lyrics.refresh();
        this.paint();
    }

    public async run() {
        this.enter();
        try {
            let cursor = 0;
            for (;;) {
                this.show({
                    crumb: "main",
                    body: () => this.mainBody(cursor),
                    help: () => {
                        const h: Help = [["↑↓", "move"], ["enter", "select"]];
                        if (this.player.state !== PlayerState.Idle) h.push(["←→", "seek"]);
                        h.push(["space", "play/pause"]);
                        if (this.queue.upcoming.length) h.push(["n", "next"]);
                        h.push(["l", "lyrics"], ["+/-", "volume"], ["q", "quit"]);
                        return h;
                    },
                });
                const { name, ch } = await this.key();
                if (ch === "l") { await this.lyrics.run(); continue; }
                if (ch === "r") { this.queue.cycleRepeat(); continue; }
                if (ch === "s") { this.queue.toggleShuffle(); continue; }
                switch (name) {
                    case KEYS.UP:
                        cursor = (cursor - 1 + this.options.length) % this.options.length;
                        break;
                    case KEYS.DOWN:
                        cursor = (cursor + 1) % this.options.length;
                        break;
                    case KEYS.ESCAPE:
                        cursor = this.options.length - 1; // Exit is the last option
                        break;
                    case KEYS.LEFT:
                    case KEYS.RIGHT:
                        this.seek(name === KEYS.LEFT ? -SEEK : SEEK);
                        break;
                    case KEYS.ENTER:
                        this.setToast();
                        try {
                            await this.options[cursor][2]();
                        } catch (e) {
                            this.setToast(`Error: ${(e as Error).message}`, "error");
                        }
                        break;
                }
            }
        } catch (e) {
            this.leave(); // so the error message lands on the normal screen
            throw e;
        }
    }

    // ---- terminal lifecycle ----

    private enter() {
        if (this.active) return;
        this.active = true;
        process.stdout.write(ALT_ON);
        process.on("exit", this.leave);
        for (const sig of ["SIGTERM", "SIGHUP"] as const) process.on(sig, () => process.exit(0));
        process.stdout.on("resize", this.paint);
    }

    private leave = () => {
        if (!this.active) return;
        this.active = false;
        this.screen = undefined;
        this.stopTicker();
        if (this.toastTimer) clearTimeout(this.toastTimer);
        process.stdout.off("resize", this.paint);
        process.stdout.write(ALT_OFF);
    };

    private quit(): never {
        this.leave();
        process.exit(0);
    }

    // ---- painting ----

    private show(screen: Screen) {
        this.screen = screen;
        if (!this.ticker) {
            // only repaints while something is playing/loading; unref'd so it never keeps the process alive
            this.ticker = setInterval(() => { if (this.nowPlaying) this.paint(); }, 250);
            this.ticker.unref();
        }
        this.paint();
    }

    private stopTicker() {
        if (this.ticker) clearInterval(this.ticker);
        this.ticker = undefined;
    }

    private paint = () => {
        const s = this.screen;
        if (!s || !this.active) return;
        const cols = Math.max(20, process.stdout.columns || 80);
        const rows = Math.max(8, process.stdout.rows || 24);
        process.stdout.write(buildFrame({
            cols, rows, theme: this.theme,
            crumb: s.crumb,
            body: s.body(),
            toast: this.toast,
            bar: nowPlayingLines(this.nowInfo(), cols, this.theme),
            help: helpLine(s.help(), this.theme),
        }));
    };

    private nowInfo(): NowInfo {
        const st = this.player.state;
        const mode = !this.nowPlaying ? "idle"
            : st === PlayerState.Playing ? "playing"
            : st === PlayerState.Paused ? "paused" : "loading";
        return {
            title: this.nowPlaying, mode,
            position: this.player.position, duration: this.player.duration,
            volume: this.player.volume, tick: Date.now() / 100,
        };
    }

    private setToast(text?: string, kind: "info" | "error" = "info") {
        if (this.toastTimer) clearTimeout(this.toastTimer);
        this.toast = text ? { text, kind } : undefined;
        if (text) {
            this.toastTimer = setTimeout(() => { this.toast = undefined; this.paint(); }, 4000);
            this.toastTimer.unref();
        }
        this.paint();
    }

    private mainBody(cursor: number): string[] {
        const t = this.theme;
        const labelW = Math.max(...this.options.map(([l]) => l.length));
        const lines = this.options.map(([label, hint], i) => i === cursor
            ? `  ${t.accent("▸")} ${t.accent(t.bold(label.padEnd(labelW)))}  ${t.dim(hint)}`
            : `    ${label.padEnd(labelW)}  ${t.dim(hint)}`);
        lines.push("", t.dim(`  r repeat: ${this.queue.repeat} · s shuffle: ${this.queue.shuffle ? "on" : "off"}`));
        const up = this.queue.upcoming;
        if (up.length) {
            const cols = process.stdout.columns || 80;
            lines.push("", t.dim(truncate(`  Up next (${up.length}): ${up[0].track?.title ?? up[0].label} ${STATE_GLYPH[up[0].state]}`, cols - 2)));
        }
        return lines;
    }

    // ---- input ----

    /** Next key that no global shortcut consumed. Global: space, +/-, n (playlist), q. */
    private async key(): Promise<Key> {
        for (;;) {
            const k = await this.input.getKey();
            if (k.name === KEYS.SPACE) this.player.play_pause();
            else if (k.ch === "+" || k.ch === "=") this.volume(VOL_STEP);
            else if (k.ch === "-" || k.ch === "_") this.volume(-VOL_STEP);
            else if (k.ch === "n") this.next();
            else if (k.ch === "q") this.quit();
            else return k;
            this.paint();
        }
    }

    private volume(delta: number) {
        this.player.volume = Math.min(100, Math.max(0, this.player.volume + delta));
        this.setToast(`Volume ${this.player.volume}%`);
    }

    private seek(delta: number) {
        if (this.player.state === PlayerState.Idle) return;
        const max = this.player.duration;
        let to = Math.max(0, this.player.position + delta);
        if (max !== undefined) to = Math.min(to, Math.max(0, max - 1));
        this.player.seek(to);
    }

    // ---- sub-screens ----

    private async prompt(label: string): Promise<string> {
        let text = "";
        this.show({
            crumb: "input",
            body: () => [`  ${this.theme.accent(label)}`, "", `  ${this.theme.accent("›")} ${text}${this.theme.sel(" ")}`],
            help: () => [["enter", "confirm"], ["esc", "cancel"], ["ctrl+u", "clear"]],
        });
        return this.input.getWord((w) => { text = w; this.paint(); });
    }

    /** Scrollable vertical list. Returns the chosen index, or undefined on escape. `onEnter` keeps the list open instead. */
    private async select(title: string, source: string[] | (() => string[]), onEnter?: (i: number) => void, enterLabel = "play", start = 0): Promise<number | undefined> {
        const list = () => (typeof source === "function" ? source() : source);
        const t = this.theme;
        let cursor = start;
        let top = 0;
        for (;;) {
            this.show({
                crumb: title,
                body: () => {
                    const items = list();
                    cursor = Math.min(cursor, Math.max(0, items.length - 1));
                    const h = Math.max(1, bodyRows(process.stdout.rows || 24) - 2);
                    if (cursor < top) top = cursor;
                    if (cursor >= top + h) top = cursor - h + 1;
                    top = Math.max(0, Math.min(top, Math.max(0, items.length - h)));
                    const cols = process.stdout.columns || 80;
                    const more = items.length > h ? `  ${top + 1}-${Math.min(items.length, top + h)} of ${items.length}` : "";
                    const lines = [`  ${t.dim(`${items.length} ${items.length === 1 ? "item" : "items"}${more}`)}`, ""];
                    if (!items.length) lines.push(`  ${t.dim("(empty)")}`);
                    items.slice(top, top + h).forEach((item, j) => {
                        const i = top + j;
                        const text = truncate(item, Math.max(1, cols - 6));
                        lines.push(i === cursor ? `  ${t.accent("▸")} ${t.accent(t.bold(text))}` : `    ${text}`);
                    });
                    return lines;
                },
                help: () => {
                    const h: Help = [["↑↓", "move"], ["enter", onEnter ? enterLabel : "choose"]];
                    if (list().length > 10) h.push(["pgup/pgdn", "page"]);
                    h.push(["space", "play/pause"], ["esc", "back"], ["q", "quit"]);
                    return h;
                },
            });
            const page = Math.max(1, bodyRows(process.stdout.rows || 24) - 3);
            const key = (await this.key()).name;
            const items = list(); // may have changed while waiting (live queue)
            switch (key) {
                case KEYS.UP: cursor = Math.max(0, cursor - 1); break;
                case KEYS.DOWN: cursor = Math.min(items.length - 1, cursor + 1); break;
                case KEYS.PAGEUP: cursor = Math.max(0, cursor - page); break;
                case KEYS.PAGEDOWN: cursor = Math.min(items.length - 1, cursor + page); break;
                case KEYS.HOME: cursor = 0; break;
                case KEYS.END: cursor = Math.max(0, items.length - 1); break;
                case KEYS.ENTER:
                    if (!items.length) break;
                    if (!onEnter) return cursor;
                    onEnter(cursor);
                    break;
                case KEYS.ESCAPE: return undefined;
            }
        }
    }

    private async pickPlaylist(title: string): Promise<string | undefined> {
        const playlists = this.playlist.ListPlaylists();
        if (!playlists.length) {
            this.setToast("No playlists yet. Use Create Playlist first.", "error");
            return undefined;
        }
        const i = await this.select(title, playlists);
        return i === undefined ? undefined : playlists[i];
    }

    private async playSong() {
        const query = await this.prompt("Which song?");
        if (!query) return;
        const song = await this.pickSong(query);
        if (song) this.queue.playNow(song.title, song.link);
    }

    /** Show a spinner while `work` runs. Keys stay queued in Input and are read afterwards. */
    private async busy<T>(crumb: string, text: string, work: () => Promise<T>): Promise<T> {
        this.show({
            crumb,
            body: () => [`  ${this.theme.accent(spinner(Date.now() / 100))} ${text}`],
            help: () => [["ctrl+c", "quit"]],
        });
        const timer = setInterval(this.paint, 100);
        try {
            return await work();
        } finally {
            clearInterval(timer);
        }
    }

    /** Search and let the user choose. Nothing is downloaded here. */
    private async pickSong(query: string): Promise<{ title: string; link: string } | undefined> {
        const results = await this.busy("searching", `Searching ${this.theme.bold(truncate(`"${query}"`, 60))}...`, () => searchYoutube(query));
        if (!results.length) {
            this.setToast(`No results for "${query}"`, "error");
            return undefined;
        }
        // duration goes first so a long title can't truncate it away
        const rows = results.map((r) => {
            const d = r.durationSec;
            const time = d === undefined ? "" : `${Math.floor(d / 60)}:${String(Math.floor(d % 60)).padStart(2, "0")}`;
            return `${time.padStart(7)}  ${r.title}${r.artist ? ` · ${r.artist}` : ""}`;
        });
        const i = await this.select(`results for "${truncate(query, 40)}"`, rows);
        return i === undefined ? undefined : { title: results[i].title, link: `https://www.youtube.com/watch?v=${results[i].id}` };
    }

    private async playOffline() {
        const tracks = this.player.cachedTracks();
        if (!tracks.length) {
            this.setToast("No downloaded songs yet", "error");
            return;
        }
        const rows = tracks.map((s) => `${s.title}${s.artist ? ` · ${s.artist}` : ""}`);
        // enter plays from the chosen song to the end of the list
        await this.select("offline songs", rows, (i) => this.queue.playCached(tracks.slice(i)));
    }

    private async addToQueue() {
        for (;;) { // keep prompting so several songs can be lined up in one go
            const query = await this.prompt("Add which song? (empty to finish)");
            if (!query) return;
            const song = await this.pickSong(query);
            if (!song) continue;
            this.queue.add(song.title, song.link);
            this.setToast(`Queued "${song.title}"`);
        }
    }

    private async viewQueue() {
        const items = () => this.queue.upcoming.map((it, i) =>
            `${String(i + 1).padStart(2)}. ${it.label}  ${it.state === "failed" ? `✗ ${it.error ?? "failed"}` : STATE_GLYPH[it.state]}`);
        await this.select("Queue", items, (i) => this.queue.remove(i), "remove");
    }

    private async showPlaylistMenu() {
        const items: [string, () => Promise<void>][] = [
            ["List Playlists", () => this.listPlaylists()],
            ["Create Playlist", () => this.createPlaylist()],
            ["Play Playlist", () => this.playPlaylist()],
            ["Add Song", () => this.addSong()],
        ];
        let i: number | undefined = 0;
        for (;;) {
            i = await this.select("Playlist options", items.map(([label]) => label), undefined, "play", i);
            if (i === undefined) return;
            this.setToast();
            await items[i][1]();
        }
    }

    private async listPlaylists() {
        const name = await this.pickPlaylist("Playlists");
        if (!name) return;
        const songs = this.playlist.GetSongs(name);
        await this.select(`${name} · ${songs.length} songs`,
            songs.map((s, i) => `${String(i + 1).padStart(2)}. ${s.name}`),
            (i) => this.queue.playNow(songs[i].name, songs[i].link));
    }

    private async createPlaylist() {
        const name = await this.prompt("Name of the new playlist?");
        if (!name) return;
        this.setToast(this.playlist.CreatePlaylist(name) ? `Playlist "${name}" created` : `Playlist "${name}" already exists`);
    }

    private async playPlaylist() {
        const name = await this.pickPlaylist("Play playlist");
        if (!name) return;
        const songs = this.playlist.GetSongs(name);
        if (!songs.length) {
            this.setToast(`Playlist "${name}" is empty`, "error");
            return;
        }
        this.queue.clear();
        songs.forEach((song, i) => (i === 0 ? this.queue.playNow(song.name, song.link) : this.queue.add(song.name, song.link)));
        this.setToast(`Playing "${name}" (${songs.length} songs)`);
    }

    private async addSong() {
        const name = await this.pickPlaylist("Select playlist");
        if (!name) return;
        const query = await this.prompt(`Song to add to ${name}?`);
        if (!query) return;
        const song = await this.pickSong(query);
        if (!song) return;
        const added = await this.playlist.AddSong(name, song.title, song.link);
        this.setToast(added ? `"${song.title}" added to ${name}` : `"${song.title}" is already in ${name}`);
    }
}
