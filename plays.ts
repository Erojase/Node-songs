import fs from "fs";
import path from "path";
import type { Track } from "./fetcher";
import { savable } from "./history";
import { dataDir } from "./paths";

export type Played = Track & { plays: number; lastPlayed: number };

/** How often each song was really listened to: half of it or 4 minutes, never songs under 30s. */
export class Plays {
    private tracks: Played[] = [];
    private current?: { track: Track; heard: number; position: number; counted: boolean };

    constructor(private readonly file: string = path.join(dataDir, "plays.json")) {
        try {
            const data: unknown = JSON.parse(fs.readFileSync(file, "utf-8"));
            if (Array.isArray(data)) this.tracks = data.filter((t) => typeof t?.id === "string" && typeof t.title === "string" && typeof t.plays === "number");
        } catch { /* none yet, or unreadable: start empty */ }
    }

    /** Most played first; ties go to the most recent. */
    list(): readonly Played[] {
        return [...this.tracks].sort((a, b) => b.plays - a.plays || b.lastPlayed - a.lastPlayed);
    }

    /** A song started: listening is measured from here. */
    start(track: Track): void {
        this.current = { track, heard: 0, position: 0, counted: false };
    }

    /** Call about once a second with what is playing. Only small forward steps count, so pauses and seeks do not. */
    tick(id: string | undefined, position: number, duration?: number): void {
        const c = this.current;
        if (!c || c.track.id !== id) return;
        const step = position - c.position;
        c.position = position;
        if (step > 0 && step <= 2) c.heard += step;
        const length = c.track.durationSec ?? duration;
        if (c.counted || !length || length < 30 || c.heard < Math.min(length / 2, 240)) return;
        c.counted = true;
        const old = this.tracks.find((t) => t.id === c.track.id);
        const entry = { ...savable(c.track), plays: (old?.plays ?? 0) + 1, lastPlayed: Date.now() };
        this.tracks = [entry, ...this.tracks.filter((t) => t.id !== entry.id)];
        try {
            fs.writeFileSync(this.file + ".tmp", JSON.stringify(this.tracks));
            fs.renameSync(this.file + ".tmp", this.file);
        } catch { /* best-effort: counting must never stop playback */ }
    }
}
