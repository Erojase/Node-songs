import fs from "fs";
import path from "path";
import type { Track } from "./fetcher";
import type { Player } from "./player";

export type ItemState = "queued" | "preparing" | "ready" | "failed";

export type RepeatMode = "off" | "one" | "all";

export interface QueueItem {
    label: string;
    link?: string; // saved watch URL (playlist songs); label is searched otherwise
    state: ItemState;
    error?: string;
    track?: Track;
    job?: Promise<void>;
}

type PlayerLike = Pick<Player, "prepare" | "playPrepared" | "playQuery" | "currentTrack">;

const LOOKAHEAD = 3; // songs prepared ahead of the current one (a long playlist is not downloaded in one go)
const MAX_FAILURES = 3; // start failures in a row (no network) before the queue stops
const RADIO_BATCH = 10; // related songs lined up per refill

export interface Radio {
    on(): boolean;
    related(seed: Track): Promise<{ name: string; link: string }[]>;
    heard(): readonly Track[]; // never picked again
}

// uploads of one song differ in id and in title noise; "(Live)" or "(Remix)" stay distinct
const songKey = (title: string) => title.toLowerCase()
    .replace(/[([][^)\]]*\b(official|video|audio|lyrics?|visualizer|remaster(ed)?|4k|hd)\b[^)\]]*[)\]]/g, "")
    .replace(/\s+/g, " ").trim();

// A song with a known track goes straight to its file: it is never searched again.
const item = (label: string, link?: string, track?: Track): QueueItem =>
    track ? { label, link, track, state: "ready", job: Promise.resolve() } : { label, link, state: "queued" };

// The saved file may be damaged or hand-edited: keep only the entries that make sense.
function load(file: string): QueueItem[] {
    try {
        return (JSON.parse(fs.readFileSync(file, "utf8")) as any[])
            .filter((e) => typeof e?.label === "string")
            .map((e) => item(e.label, typeof e.link === "string" ? e.link : undefined,
                typeof e.track?.id === "string" && typeof e.track.title === "string" ? e.track : undefined));
    } catch {
        return [];
    }
}

/** Live queue: upcoming songs download one at a time while the current one plays, then play back to back. */
export class Queue {
    public current: QueueItem | undefined;
    public readonly upcoming: QueueItem[] = [];
    public repeat: RepeatMode = "off";
    public shuffle = false;

    /** Told about every song that actually started (for the history). */
    public onPlayed: (track: Track) => void = () => { };

    /** Continues with related songs when the queue runs out. */
    public radio?: Radio;

    private refillGen = 0; // the `gen` with a related lookup in flight
    private ended = false; // the current song finished during that lookup
    private sounding: QueueItem | undefined; // started last and not over: a song that fails to start leaves it playing
    private stopped = false; // by MAX_FAILURES, until the next advance
    private gen = 0; // bumped on every switch of the current song; stale async work compares against it
    private pumping = false;
    private failures = 0; // consecutive start failures
    private saved = "";
    private readonly onChange: () => void;

    /** With `file`, the songs of the last session come back as upcoming; nothing plays until asked. */
    constructor(private player: PlayerLike, onChange: () => void, private onError: (msg: string) => void, private rng: () => number = Math.random, private file?: string) {
        if (file) this.upcoming.push(...load(file));
        this.onChange = () => { this.save(); onChange(); };
    }

    // Called on every change, so a quit, crash or closed terminal loses nothing.
    private save() {
        if (!this.file) return;
        const songs = this.current ? [this.current, ...this.upcoming] : this.upcoming;
        const text = JSON.stringify(songs.map(({ label, link, track }) => ({ label, link, track })));
        if (text === this.saved) return;
        try {
            fs.mkdirSync(path.dirname(this.file), { recursive: true });
            fs.writeFileSync(this.file + ".part", text);
            fs.renameSync(this.file + ".part", this.file);
            this.saved = text;
        } catch { /* best-effort */ }
    }

    /** Line a song up. Starts right away when nothing is playing. */
    public add(label: string, link?: string) {
        const at = this.shuffle ? Math.floor(this.rng() * (this.upcoming.length + 1)) : this.upcoming.length;
        this.upcoming.splice(at, 0, { label, link, state: "queued" });
        if (!this.current) this.advance();
        else {
            this.pump();
            this.onChange();
        }
    }

    /** Play now, keeping the rest of the queue. A known `track` is played as is, never searched again. */
    public playNow(label: string, link?: string, track?: Track) {
        this.upcoming.unshift(track ? { label, track, state: "ready", job: Promise.resolve() } : { label, link, state: "queued" });
        this.advance();
    }

    /** Replace the queue with already-downloaded songs: they are never searched again, so this works offline. */
    public playCached(tracks: Track[]) {
        this.failures = 0;
        this.upcoming.length = 0;
        this.upcoming.push(...tracks.map((track) => item(track.title, undefined, track)));
        if (this.shuffle) this.mix(1); // the first one is the song that was picked
        this.advance();
    }

    /** Skip to the next song. False when nothing is queued. */
    public next(): boolean {
        if (!this.upcoming.length && !(this.current && (this.repeat === "all" || this.radio?.on()))) return false;
        this.leave(true);
        return true;
    }

    public cycleRepeat() {
        this.repeat = this.repeat === "off" ? "all" : this.repeat === "all" ? "one" : "off";
        this.onChange();
    }

    /** Turning it on reorders the upcoming songs; turning it off keeps the order they are in. */
    public toggleShuffle() {
        this.shuffle = !this.shuffle;
        if (this.shuffle) this.mix(0);
        this.pump();
        this.onChange();
    }

    // Fisher-Yates over upcoming[from..]
    private mix(from: number) {
        const a = this.upcoming;
        for (let i = a.length - 1; i > from; i--) {
            const j = from + Math.floor(this.rng() * (i - from + 1));
            [a[i], a[j]] = [a[j], a[i]];
        }
    }

    // The current song ended or was skipped: the repeat mode decides whether it comes back. Songs that fail to
    // start, or are replaced by playNow, never do, so the failure limit still ends a dead queue.
    private leave(skipped: boolean) {
        const cur = this.current;
        if (cur) {
            // a fresh item: the old one's job may still be in flight
            const again = item(cur.label, cur.link, cur.track);
            if (this.repeat === "all") this.upcoming.push(again);
            else if (this.repeat === "one" && !skipped) this.upcoming.unshift(again);
        }
        if (!this.upcoming.length && cur?.track && this.radio?.on()) {
            this.ended ||= !skipped; // a skipped song keeps playing until the next one is found
            if (this.refillGen !== this.gen) void this.refill(cur.track, this.radio);
            return;
        }
        this.advance();
    }

    // One lookup per refill, never retried. Anything picked meanwhile wins over its result.
    private async refill(seed: Track, radio: Radio) {
        const gen = this.gen;
        this.refillGen = gen;
        let songs: QueueItem[] = [];
        let message = "no new related songs";
        try {
            const known = [...radio.heard(), seed];
            const ids = new Set(known.map((t) => t.id));
            const titles = new Set(known.map((t) => songKey(t.title)));
            for (const { name, link } of await radio.related(seed)) {
                const id = link.split("v=")[1];
                const key = songKey(name);
                if (ids.has(id) || titles.has(key)) continue;
                ids.add(id);
                titles.add(key);
                songs.push({ label: name, link, state: "queued" });
                if (songs.length === RADIO_BATCH) break;
            }
        } catch (e) {
            message = (e as Error).message;
        }
        if (gen !== this.gen) return;
        this.refillGen = 0;
        if (this.upcoming.length) songs = []; // the user queued something
        else if (!songs.length) this.onError(`radio: ${message}`);
        this.upcoming.push(...songs);
        if (this.shuffle) this.mix(0);
        if (this.upcoming.length || this.ended) this.advance();
    }

    public remove(index: number) {
        this.upcoming.splice(index, 1);
        this.pump();
        this.onChange();
    }

    public clear() {
        this.failures = 0;
        this.upcoming.length = 0;
        this.onChange();
    }

    private advance() {
        const item = this.upcoming.shift();
        const gen = ++this.gen;
        this.ended = false;
        this.stopped = false;
        this.current = item ?? this.sounding;
        this.onChange();
        if (!item) {
            this.failures = 0;
            return;
        }
        this.start(item, gen);
        this.pump();
    }

    private async start(item: QueueItem, gen: number) {
        const onFinish = () => {
            if (this.sounding === item) this.sounding = undefined;
            if (this.current === item) this.leave(false);
        };
        try {
            if (item.job && item.state !== "preparing") {
                await item.job; // look-ahead already prepared (or is preparing) it: play the finished file
                if (gen !== this.gen) return; // replaced while preparing
                await this.player.playPrepared(item.track!, onFinish);
            } else {
                // Not prepared: play straight from the query so a slow start can use the instant preview.
                const id = item.link?.split("v=")[1];
                item.state = "preparing";
                item.job = this.player.playQuery(id ? { id } : { keyword: item.label }, onFinish);
                this.onChange();
                await item.job;
                item.track ??= this.player.currentTrack;
                item.state = "ready";
                this.onChange(); // the track is known now
            }
            if (gen !== this.gen) return;
            this.failures = 0;
            this.sounding = item;
            if (item.track) this.onPlayed(item.track);
        } catch (e) {
            if (gen !== this.gen) return;
            item.state = "failed";
            const message = `${item.label}: ${(e as Error).message}`;
            if (++this.failures >= MAX_FAILURES && this.upcoming.length) {
                this.stop();
                // the stop goes first: a long error may be cut off on screen
                this.onError(`queue stopped after ${MAX_FAILURES} failures (n resumes). ${message}`);
            } else {
                this.onError(message);
                this.advance();
            }
        }
    }

    // Keeps the upcoming songs. The ones look-ahead already failed on are retried when the queue resumes.
    private stop() {
        this.failures = 0;
        this.stopped = true;
        this.current = this.sounding;
        for (const item of this.upcoming) {
            if (item.state !== "failed") continue;
            item.state = "queued";
            item.job = item.error = undefined;
        }
        this.onChange();
    }

    // One shared job per item, so look-ahead and "reached the front" never download twice.
    private prepare(item: QueueItem): Promise<void> {
        return item.job ??= (async () => {
            item.state = "preparing";
            this.onChange();
            try {
                const id = item.link?.split("v=")[1];
                item.track = await this.player.prepare(id ? { id } : { keyword: item.label });
                item.state = "ready";
            } catch (e) {
                item.state = "failed";
                item.error = (e as Error).message;
                throw e;
            } finally {
                this.onChange();
            }
        })();
    }

    // Sequential on purpose: parallel extractions get throttled/rejected. The song being waited on goes first.
    private async pump() {
        if (this.pumping) return;
        this.pumping = true;
        try {
            for (;;) {
                await this.current?.job?.catch(() => { /* handled in start() */ });
                // nothing is prepared while the queue is stopped
                const item = this.current && !this.stopped && this.upcoming.slice(0, LOOKAHEAD).find((i) => i.state === "queued");
                if (!item) break;
                await this.prepare(item).catch(() => { /* surfaced when the item is reached */ });
            }
        } finally {
            this.pumping = false;
        }
    }
}
