// The GUI protocol: one JSON command per line in, one JSON event per line out.
import { cleanTitle, parseLink } from "./links";
import { Player, PlayerState } from "./player";
import type { Playlist } from "./playlist";
import { Queue, type ItemState, type QueueItem } from "./queue";
import type { Settings } from "./settings";
import type { SearchResult } from "./sources/types";

type ItemView = { label: string; state: ItemState };
type ResultView = { title: string; artist: string | null; durationSec: number | null; link: string };
export type EngineEvent =
    | { event: "state"; playback: "idle" | "paused" | "playing"; current: (ItemView & { title: string; artist: string | null; link: string | null }) | null;
        position: number; duration: number | null; volume: number; upcoming: ItemView[] }
    | { event: "playlists"; playlists: { name: string; songs: { name: string; link: string | null }[] }[] }
    | { event: "results"; query: string; results: ResultView[] }
    | { event: "error"; message: string; query?: string }; // query: the search that failed

export type EnginePlayer = Pick<Player, "prepare" | "playPrepared" | "playQuery" | "lookup" | "currentTrack" | "play_pause" | "seek" | "volume" | "position" | "duration" | "state">;

interface Deps {
    player: EnginePlayer;
    playlists: Playlist;
    search: (query: string) => Promise<SearchResult[]>;
    send: (e: EngineEvent) => void;
    settings?: Pick<Settings, "set">; // keeps the volume for the next launch
}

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

// Queue.remove uses splice, where -1 would drop the last song.
function index(value: unknown, length: number): number {
    const i = num(value, "index");
    if (!Number.isInteger(i) || i < 0 || i >= length) throw new Error(`No song at index ${i}`);
    return i;
}

export function createEngine({ player, playlists, search, send, settings }: Deps) {
    const fail = (message: string) => send({ event: "error", message });
    const view = (item: QueueItem): ItemView => ({ label: item.label, state: item.state });

    function publish() {
        const item = queue.current;
        const track = item?.track;
        send({
            event: "state",
            playback: PLAYBACK[player.state],
            current: item ? { ...view(item), title: track?.title ?? item.label, artist: track?.artist ?? null, link: item.link ?? track?.webUrl ?? null } : null,
            position: player.position,
            duration: player.duration ?? null,
            volume: player.volume,
            upcoming: queue.upcoming.map(view),
        });
    }

    const queue = new Queue(player, publish, fail);

    function sendPlaylists() {
        send({
            event: "playlists",
            playlists: playlists.ListPlaylists().map((name) => {
                try {
                    return { name, songs: playlists.GetSongs(name).map((s) => ({ name: s.name, link: s.link ?? null })) };
                } catch (e) {
                    fail((e as Error).message); // still listed, so it can be deleted
                    return { name, songs: [] };
                }
            }),
        });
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
        if (run === searches) send(answer); // else a newer search replaced this one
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
        if (cmd === "playlist.play") {
            const [first, ...rest] = playlists.GetSongs(name);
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
        else if (cmd === "toggle") { player.play_pause(); publish(); }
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

    return { handle, publish };
}
