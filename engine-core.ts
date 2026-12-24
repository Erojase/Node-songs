// The GUI protocol: one JSON command per line in, one JSON event per line out.
import fs from "fs";
import type { Covers } from "./covers";
import { cleanTitle, parseLink } from "./links";
import { LyricsCandidate, LyricsClient, parseLrc } from "./lyrics";
import { Player, PlayerState } from "./player";
import { parseSongList, type ISong, type Playlist } from "./playlist";
import { Queue, type ItemState, type QueueItem, type Radio, type RepeatMode } from "./queue";
import type { Track } from "./fetcher";
import type { History } from "./history";
import type { Plays } from "./plays";
import type { Settings, SettingsData } from "./settings";
import type { SearchResult } from "./sources/types";

type ItemView = { label: string; state: ItemState; link: string | null };
type ResultView = { title: string; artist: string | null; durationSec: number | null; link: string };
type LyricsEvent = { event: "lyrics" } & (
    | { status: "waiting" | "loading" | "missing" } // waiting: for the song itself
    | { status: "failed"; message: string }
    // title and artist of the record that matched; lines have no time when unsynced, and there are none in an instrumental
    | { status: "ready"; title: string; artist: string; lines: { time: number | null; text: string }[] });
export type EngineEvent =
    | { event: "state"; playback: "idle" | "paused" | "playing"; current: (ItemView & { title: string; artist: string | null }) | null;
        position: number; duration: number | null; volume: number; upcoming: ItemView[];
        repeat: RepeatMode; shuffle: boolean; canNext: boolean }
    | { event: "playlists"; playlists: { name: string; songs: { name: string; link: string | null }[] }[] }
    | { event: "cover"; link: string; path: string } // a local image for every song with that link
    | LyricsEvent
    | { event: "library"; kind: LibraryKind; songs: { id: string; name: string; artist: string | null; link: string | null }[] }
    | { event: "import"; name: string; done: number; total: number; added: number; skipped: number; failed: number; finished: boolean }
    | ({ event: "settings" } & SettingsData)
    | { event: "results"; query: string; results: ResultView[] }
    | { event: "error"; message: string; query?: string }; // query: the search that failed

// The lists the app keeps itself; they look like playlists but cannot be edited.
export type LibraryKind = "history" | "most" | "offline";
const MOST_PLAYED_MAX = 50;

export type EnginePlayer = Pick<Player, "prepare" | "playPrepared" | "playQuery" | "lookup" | "currentTrack" | "play_pause" | "seek" | "volume" | "position" | "duration" | "state" | "cachedTracks">;

interface Deps {
    player: EnginePlayer;
    playlists: Playlist;
    lyrics: Pick<LyricsClient, "lookup">;
    search: (query: string) => Promise<SearchResult[]>;
    covers: Pick<Covers, "want">;
    send: (e: EngineEvent) => void;
    settings?: Pick<Settings, "set" | "snapshot">;
    history?: Pick<History, "add" | "list">; // songs radio must not repeat
    related?: Radio["related"]; // what radio continues with
    plays?: Pick<Plays, "list" | "start" | "tick">;
    queueFile?: string; // the queue is saved there and restored from it
    youtubePlaylist?: (url: string) => Promise<ISong[]>;
    rng?: () => number;
}

// shortcut: covers of the next songs only, later ones are asked for as the queue moves up
const QUEUE_COVERS = 50;

const PLAYBACK = { [PlayerState.Idle]: "idle", [PlayerState.Paused]: "paused", [PlayerState.Playing]: "playing" } as const;

function text(value: unknown, field: string): string {
    if (typeof value !== "string" || !value.trim()) throw new Error(`"${field}" must be a non-empty string`);
    return value.trim();
}

function num(value: unknown, field: string): number {
    if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`"${field}" must be a number`);
    return value;
}

/** The video a song was chosen as. Without one the song is searched for by name. */
function songLink(value: unknown): string | undefined {
    if (value == null) return undefined;
    const video = parseLink(text(value, "link"))?.video;
    if (!video) throw new Error("Only YouTube links are supported");
    return video;
}

function lyricsView(best: LyricsCandidate | undefined): LyricsEvent {
    if (!best) return { event: "lyrics", status: "missing" };
    const { trackName: title, artistName: artist, syncedLyrics, plainLyrics, instrumental } = best.record;
    let lines: { time: number | null; text: string }[] = parseLrc(syncedLyrics ?? "").map((l) => ({ time: l.timeMs / 1000, text: l.text }));
    const plain = plainLyrics?.trim();
    if (instrumental) lines = [];
    else if (!lines.length && plain) lines = plain.split(/\r?\n/).map((text) => ({ time: null, text }));
    else if (!lines.length) return { event: "lyrics", status: "missing" };
    return { event: "lyrics", status: "ready", title, artist, lines };
}

// Queue.remove uses splice, where -1 would drop the last song.
function index(value: unknown, length: number): number {
    const i = num(value, "index");
    if (!Number.isInteger(i) || i < 0 || i >= length) throw new Error(`No song at index ${i}`);
    return i;
}

export function createEngine({ player, playlists, search, lyrics, covers, send, settings, history, related, plays, queueFile, youtubePlaylist, rng = Math.random }: Deps) {
    const fail = (message: string) => send({ event: "error", message });
    const view = (item: QueueItem): ItemView => ({ label: item.label, state: item.state, link: item.link ?? item.track?.webUrl ?? null });

    // what Queue.next() accepts
    function canNext(): boolean {
        return !!(queue.upcoming.length || (queue.current && (queue.repeat === "all" || (queue.radio?.on() && queue.current.track))));
    }

    function publish() {
        const item = queue.current;
        const track = item?.track;
        send({
            event: "state",
            playback: PLAYBACK[player.state],
            current: item ? { ...view(item), title: track?.title ?? item.label, artist: track?.artist ?? null } : null,
            position: player.position,
            duration: player.duration ?? null,
            volume: player.volume,
            upcoming: queue.upcoming.map(view),
            repeat: queue.repeat,
            shuffle: queue.shuffle,
            canNext: canNext(),
        });
        for (const shown of [queue.current, ...queue.upcoming.slice(0, QUEUE_COVERS)]) if (shown) covers.want(view(shown).link);
        followSong();
    }

    // While the GUI shows lyrics, they are looked up for every new current song.
    let lyricsOpen = false;
    let lyricsFor: string | undefined;
    let lyricsAbort: AbortController | undefined;
    function followSong() {
        const track = queue.current?.track;
        if (!lyricsOpen || lyricsFor === (track?.id ?? "")) return;
        lyricsFor = track?.id ?? "";
        lyricsAbort?.abort();
        if (!track) return send({ event: "lyrics", status: "waiting" });
        const { signal } = lyricsAbort = new AbortController();
        send({ event: "lyrics", status: "loading" });
        // shortcut: takes the best match, add a chooser (as in screens/lyrics.ts) if wrong lyrics show up often
        void lyrics.lookup(track, signal).then((found) => lyricsView(found[0]))
            .catch((e): LyricsEvent => ({ event: "lyrics", status: "failed", message: e instanceof Error ? e.message : String(e) }))
            .then((answer) => { if (!signal.aborted) send(answer); }); // aborted: another song, or closed
    }

    /** Opening again looks them up again, which is how the GUI retries. */
    function showLyrics(open: unknown) {
        if (typeof open !== "boolean") throw new Error(`"open" must be true or false`);
        lyricsOpen = open;
        lyricsFor = undefined;
        lyricsAbort?.abort();
        followSong();
    }

    const queue = new Queue(player, publish, fail, rng, queueFile);
    let libraryShown: LibraryKind | undefined; // sent again as songs play
    queue.onPlayed = (track) => {
        history?.add(track);
        plays?.start(track);
        if (libraryShown) sendLibrary(libraryShown);
    };
    if (settings && history && related) queue.radio = { on: () => settings.snapshot().radio, related, heard: () => history.list() };

    const NUMBERS = ["cacheSizeMb", "cacheAgeDays", "streamTtlHours"] as const;
    const TOGGLES = ["progressive", "radio"] as const;

    function changeSetting(key: unknown, value: unknown) {
        const number = NUMBERS.find((k) => k === key);
        const toggle = TOGGLES.find((k) => k === key);
        if (number) {
            const n = num(value, "value");
            if (!Number.isInteger(n) || n < 0) throw new Error(`"value" must be a whole number, 0 or more`);
            settings?.set(number, n);
        } else if (toggle) {
            if (typeof value !== "boolean") throw new Error(`"value" must be true or false`);
            settings?.set(toggle, value);
        } else throw new Error(`Unknown setting: ${key}`);
    }

    function sendSettings() {
        if (settings) send({ event: "settings", ...settings.snapshot() });
    }

    function libraryKind(value: unknown): LibraryKind {
        if (value !== "history" && value !== "most" && value !== "offline") throw new Error(`Unknown list: ${value}`);
        return value;
    }

    function libraryTracks(kind: LibraryKind): readonly Track[] {
        if (kind === "history") return history?.list() ?? [];
        if (kind === "most") return plays?.list().slice(0, MOST_PLAYED_MAX) ?? [];
        return player.cachedTracks();
    }

    function sendLibrary(kind: LibraryKind) {
        const songs = libraryTracks(kind).map((t) => ({ id: t.id, name: t.title, artist: t.artist ?? null, link: t.webUrl ?? null }));
        send({ event: "library", kind, songs });
        for (const song of songs) covers.want(song.link);
    }

    /** One song (`id`), or the whole list. Offline plays on from the chosen song, as in the terminal. */
    function playLibrary(kind: LibraryKind, id: unknown, shuffle: unknown) {
        const tracks = [...libraryTracks(kind)];
        if (id != null) {
            const at = tracks.findIndex((t) => t.id === id);
            if (at < 0) throw new Error("That song is no longer in the list");
            if (kind === "offline") queue.playCached(tracks.slice(at));
            else queue.playNow(tracks[at].title, undefined, tracks[at]);
            return;
        }
        if (!tracks.length) throw new Error("There are no songs in that list yet");
        if (shuffle === true) {
            for (let i = tracks.length - 1; i > 0; i--) {
                const j = Math.floor(rng() * (i + 1));
                [tracks[i], tracks[j]] = [tracks[j], tracks[i]];
            }
        }
        queue.playCached(tracks);
    }

    let importing = false;
    /** `from` is a YouTube playlist link or a text file with one song per line. */
    async function importSongs(name: string, from: string) {
        if (importing) throw new Error("An import is already running");
        importing = true;
        const progress = { done: 0, total: 0, added: 0, skipped: 0, failed: 0 };
        const report = (finished: boolean) => send({ event: "import", name, ...progress, finished });
        try {
            report(false);
            const link = parseLink(from);
            if (link && !link.playlist) throw new Error("Not a YouTube playlist link");
            const songs: (string | ISong)[] = link?.playlist
                ? await youtubePlaylist?.(link.playlist) ?? []
                : parseSongList(fs.readFileSync(from, "utf-8"));
            if (!songs.length) throw new Error(link ? "No videos in that playlist" : "No songs in that file");
            progress.total = songs.length;
            for (const song of songs) {
                // one job per song, so other playlist commands get their turn during a long import
                const gone = await playlistJob(async () => {
                    if (!playlists.ListPlaylists().includes(name.normalize("NFC"))) return true; // deleted or renamed meanwhile
                    const result = await playlists.ImportSongs(name, [song]);
                    progress.added += result.added;
                    progress.skipped += result.skipped;
                    progress.failed += result.failed.length;
                    progress.done++;
                    if (result.added) sendPlaylists();
                    report(false);
                    return false;
                });
                if (gone) break;
            }
        } finally {
            importing = false;
            report(true);
        }
    }

    function sendPlaylists() {
        const lists = playlists.ListPlaylists().map((name) => {
            try {
                return { name, songs: playlists.GetSongs(name).map((s) => ({ name: s.name, link: s.link ?? null })) };
            } catch (e) {
                fail((e as Error).message); // still listed, so it can be deleted
                return { name, songs: [] };
            }
        });
        send({ event: "playlists", playlists: lists });
        for (const { songs } of lists) covers.want(songs.find((s) => s.link)?.link); // it stands for the playlist
    }

    /** A pasted link names the song itself: no search, only its title is looked up (as in menu.ts). */
    async function findSongs(query: string): Promise<ResultView[]> {
        const failed = (what: string) => (e: Error): never => { throw new Error(`${what} (${e.message})`); };
        const pasted = parseLink(query);
        if (pasted) {
            const link = pasted.video;
            if (!link) throw new Error(pasted.playlist ? "That is a playlist link. Paste the link of one song" : "Only YouTube links are supported");
            const track = await player.lookup(link).catch(failed("Could not open that link"));
            return [{ title: cleanTitle(track.title), artist: track.artist ?? null, durationSec: track.durationSec || null, link }];
        }
        const found = await search(query).catch(failed(`Could not search for "${query}"`));
        if (!found.length) throw new Error(`No results for "${query}"`);
        return found.map((r) => ({
            title: r.title, artist: r.artist ?? null, durationSec: r.durationSec || null, link: `https://www.youtube.com/watch?v=${r.id}`,
        }));
    }

    let searches = 0;
    async function sendResults(query: string) {
        const run = ++searches;
        const answer = await findSongs(query).then(
            (results): EngineEvent => ({ event: "results", query, results }),
            (e: Error): EngineEvent => ({ event: "error", message: e.message, query }));
        if (run !== searches) return; // a newer search replaced this one
        send(answer);
        if (answer.event === "results") for (const result of answer.results) covers.want(result.link);
    }

    // One playlist command at a time: AddSong rewrites the file after a slow search, so overlaps lose songs.
    let chain: Promise<unknown> = Promise.resolve();
    function playlistJob(job: () => unknown): Promise<unknown> {
        const done = chain.then(job);
        chain = done.catch(() => { });
        return done;
    }

    async function playlist(cmd: string, c: Record<string, unknown>) {
        if (cmd === "playlists") return sendPlaylists();
        const name = text(c.name, "name");
        if (cmd === "playlist.covers") { // the GUI opened it
            for (const song of playlists.GetSongs(name)) covers.want(song.link);
            return;
        }
        if (cmd === "playlist.play") {
            const [first, ...rest] = c.shuffle === true ? playlists.Shuffled(name, rng) : playlists.GetSongs(name);
            if (!first) throw new Error(`Playlist "${name}" is empty`);
            queue.clear();
            queue.playNow(first.name, first.link);
            for (const song of rest) queue.add(song.name, song.link);
            return;
        }
        if (cmd === "playlist.create") {
            if (!playlists.CreatePlaylist(name)) throw new Error(`Playlist "${name}" already exists`);
        } else if (cmd === "playlist.delete") {
            if (!playlists.DeletePlaylist(name)) throw new Error(`No playlist "${name}"`);
        } else if (cmd === "playlist.add") {
            const link = c.link == null ? undefined : text(c.link, "link");
            if (!await playlists.AddSong(name, text(c.song, "song"), link)) throw new Error(`Already in "${name}"`);
        } else if (cmd === "playlist.rename") {
            const to = text(c.to, "to");
            if (!playlists.RenamePlaylist(name, to)) throw new Error(`Playlist "${to}" already exists`);
        } else if (cmd === "playlist.move") {
            if (!playlists.MoveSong(name, num(c.from, "from"), num(c.to, "to"))) throw new Error("No song at that position");
        } else if (cmd === "playlist.removeSong") {
            playlists.RemoveSong(name, index(c.index, playlists.GetSongs(name).length));
        } else throw new Error(`Unknown command: ${cmd}`);
        sendPlaylists();
    }

    async function dispatch(c: Record<string, unknown>) {
        const cmd = text(c.cmd, "cmd");
        if (cmd === "play") queue.playNow(text(c.query, "query"), songLink(c.link));
        else if (cmd === "enqueue") queue.add(text(c.query, "query"), songLink(c.link));
        else if (cmd === "search") await sendResults(text(c.query, "query"));
        else if (cmd === "lyrics") showLyrics(c.open);
        else if (cmd === "settings") sendSettings();
        else if (cmd === "settings.set") { changeSetting(c.key, c.value); sendSettings(); publish(); }
        else if (cmd === "toggle") { player.play_pause(); publish(); }
        else if (cmd === "repeat") queue.cycleRepeat();
        else if (cmd === "shuffle") queue.toggleShuffle();
        else if (cmd === "library") sendLibrary(libraryShown = libraryKind(c.kind));
        else if (cmd === "library.play") playLibrary(libraryKind(c.kind), c.id, c.shuffle);
        else if (cmd === "playlist.import") await importSongs(text(c.name, "name"), text(c.from, "from"));
        else if (cmd === "next") { if (!queue.next()) throw new Error("Nothing queued after this song"); }
        else if (cmd === "seek") { player.seek(num(c.seconds, "seconds")); publish(); }
        else if (cmd === "volume") {
            player.volume = Math.min(100, Math.max(0, num(c.value, "value")));
            settings?.set("volume", player.volume);
            publish();
        }
        else if (cmd === "remove") queue.remove(index(c.index, queue.upcoming.length));
        else if (cmd === "playlists" || cmd.startsWith("playlist.")) await playlistJob(() => playlist(cmd, c));
        else throw new Error(`Unknown command: ${cmd}`);
    }

    /** Never rejects: a bad line or a failed command becomes one `error` event. */
    async function handle(line: string): Promise<void> {
        try {
            const command = JSON.parse(line);
            if (!command || typeof command !== "object") throw new Error("Not a command object");
            await dispatch(command);
        } catch (e) {
            fail(e instanceof Error ? e.message : String(e));
        }
    }

    /** Call about once a second: counts what is listened to, for Most played. */
    function tick() {
        plays?.tick(queue.current?.track?.id, player.position, player.duration);
    }

    return { handle, publish, tick };
}
