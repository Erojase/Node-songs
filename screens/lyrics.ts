import { KEYS } from "../keys";
import { LyricsCandidate, LyricsClient, LyricLine, activeLyricIndex, parseLrc, trackKey } from "../lyrics";
import { bodyRows, spinner, truncate } from "../ui";
import { Help, SEEK, ScreenContext } from "./screen";

export class LyricsScreen {

    private readonly client = new LyricsClient();
    private active = false;
    private generation = 0;
    private trackKey = "";
    private loading = false;
    private error: string | undefined;
    private abort: AbortController | undefined;
    private candidates: LyricsCandidate[] = [];
    private chosen: LyricsCandidate | undefined;
    private lines: LyricLine[] = [];
    private cursor = 0;

    constructor(private readonly ctx: ScreenContext) {}

    /** Follow the player: look up again if the screen is open and the track changed. */
    refresh(): void {
        if (this.active) this.lookup();
    }

    private lookup(force = false): void {
        const track = this.ctx.player.currentTrack;
        const key = trackKey(track);
        if (!force && key === this.trackKey) return;
        this.trackKey = key;
        const generation = ++this.generation;
        this.abort?.abort();
        this.loading = !!track;
        this.error = track ? undefined : "No resolved track details are available yet.";
        this.candidates = [];
        this.chosen = undefined;
        this.lines = [];
        this.cursor = 0;
        this.ctx.paint();
        if (!track) return;

        const controller = new AbortController();
        this.abort = controller;
        void this.client.lookup(track, controller.signal, force).then(candidates => {
            if (!this.active || generation !== this.generation || key !== trackKey(this.ctx.player.currentTrack)) return;
            this.loading = false;
            this.candidates = candidates;
            const first = candidates[0];
            const gap = first ? first.score - (candidates[1]?.score ?? 0) : 0;
            if (first && first.score >= 0.82 && (candidates.length === 1 || gap >= 0.12)) this.choose(first);
            else if (!candidates.length) this.error = "No matching lyrics found.";
            this.ctx.paint();
        }).catch(error => {
            if (!this.active || generation !== this.generation || key !== trackKey(this.ctx.player.currentTrack)) return;
            this.loading = false;
            this.error = error instanceof Error ? error.message : String(error);
            this.ctx.paint();
        });
    }

    private choose(candidate: LyricsCandidate): void {
        this.chosen = candidate;
        this.lines = candidate.record.syncedLyrics ? parseLrc(candidate.record.syncedLyrics) : [];
        this.error = undefined;
    }

    private body(): string[] {
        const t = this.ctx.theme;
        const track = this.ctx.player.currentTrack;
        const header = [
            "  " + t.bold(truncate(track?.title ?? "Lyrics", 70)),
            ...(track?.artist ? ["  " + t.dim(track.artist)] : []),
            "",
        ];
        if (this.loading) return [...header, "  " + t.accent(spinner(Date.now() / 100)) + " Looking up lyrics…"];
        if (this.error) return [...header, "  " + t.dim(this.error), "", "  " + t.dim("Press r to retry.")];
        if (!this.chosen) {
            const visible = Math.max(1, bodyRows(process.stdout.rows || 24) - header.length - 2);
            const options = this.candidates.slice(0, visible);
            return [...header, "  " + t.dim("Choose a match (title · artist · duration):"), "", ...options.map((candidate, i) => {
                const r = candidate.record;
                const label = r.trackName + " · " + r.artistName + (r.duration ? " · " + Math.round(r.duration) + "s" : "") +
                    (r.syncedLyrics ? " · synced" : " · plain");
                return i === this.cursor
                    ? "  " + t.accent("▸") + " " + t.accent(t.bold(truncate(label, (process.stdout.columns || 80) - 6)))
                    : "    " + truncate(label, (process.stdout.columns || 80) - 6);
            })];
        }

        const record = this.chosen.record;
        const content = ["  " + t.dim("Lyrics via LRCLIB · " + (record.syncedLyrics ? "synced" : "unsynced")), ""];
        if (record.instrumental) return [...header, ...content, "  " + t.dim("Instrumental")];
        if (this.lines.length) {
            const maxLines = Math.max(1, bodyRows(process.stdout.rows || 24) - header.length - content.length);
            const active = activeLyricIndex(this.lines, this.ctx.player.position * 1000);
            const focus = Math.max(0, active);
            const start = Math.max(0, Math.min(focus - Math.floor(maxLines / 3), this.lines.length - maxLines));
            const visible = this.lines.slice(start, start + maxLines);
            return [...header, ...content, ...visible.map((line, i) => {
                const current = start + i === active;
                const text = truncate(line.text, Math.max(1, (process.stdout.columns || 80) - 6));
                return current ? "  " + t.accent("▸") + " " + t.accent(t.bold(text)) : "    " + text;
            })];
        }
        const plain = (record.plainLyrics ?? "").split(/\r?\n/).filter(Boolean);
        if (!plain.length) return [...header, ...content, "  " + t.dim("No displayable lyrics for this track.")];
        const count = Math.max(1, bodyRows(process.stdout.rows || 24) - header.length - content.length);
        return [...header, ...content, ...plain.slice(0, count).map(line => "  " + truncate(line, (process.stdout.columns || 80) - 4))];
    }

    async run(): Promise<void> {
        this.active = true;
        this.trackKey = "";
        this.ctx.show({
            crumb: "lyrics",
            body: () => this.body(),
            help: () => {
                const h: Help = [];
                if (!this.chosen && this.candidates.length) h.push(["↑↓", "choose match"], ["enter", "show"]);
                else h.push(["←→", "seek"]);
                h.push(["r", "retry"], ["esc", "back"], ["space", "play/pause"], ["q", "quit"]);
                return h;
            },
        });
        this.lookup(true);
        try {
            for (;;) {
                const key = await this.ctx.key();
                if (key.name === KEYS.ESCAPE || key.ch === "l") return;
                if (key.name === KEYS.LEFT) this.ctx.seek(-SEEK);
                else if (key.name === KEYS.RIGHT) this.ctx.seek(SEEK);
                else if (key.ch === "r" || key.ch === "R") this.lookup(true);
                else if (key.name === KEYS.UP && !this.chosen) this.cursor = Math.max(0, this.cursor - 1);
                else if (key.name === KEYS.DOWN && !this.chosen) this.cursor = Math.min(this.candidates.length - 1, this.cursor + 1);
                else if (key.name === KEYS.ENTER && !this.chosen && this.candidates[this.cursor]) this.choose(this.candidates[this.cursor]);
                this.ctx.paint();
            }
        } finally {
            this.active = false;
            this.generation++;
            this.abort?.abort();
            this.abort = undefined;
        }
    }
}
