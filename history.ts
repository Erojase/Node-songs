import fs from "fs";
import path from "path";
import type { Track } from "./fetcher";
import { dataDir } from "./paths";

/** The part of a track worth keeping on disk, enough to play it again. */
export function savable({ id, title, artist, durationSec, webUrl, source, query }: Track): Track {
    // cached songs may have lost their page URL; without one an evicted file cannot be downloaded again
    if (!webUrl && (!source || source === "youtube") && /^[\w-]{11}$/.test(id)) webUrl = `https://www.youtube.com/watch?v=${id}`;
    // stream URLs are left out on purpose: they expire
    return { id, title, artist, durationSec, webUrl, source, query };
}

/** Recently played songs, newest first, one entry per song. */
export class History {
    private tracks: Track[] = [];

    constructor(private readonly file: string = path.join(dataDir, "history.json"), private readonly max = 100) {
        try {
            const data: unknown = JSON.parse(fs.readFileSync(file, "utf-8"));
            if (Array.isArray(data)) this.tracks = data.filter((t) => typeof t?.id === "string" && typeof t.title === "string");
        } catch { /* none yet, or unreadable: start empty */ }
    }

    list(): readonly Track[] { return this.tracks; }

    add(track: Track): void {
        this.tracks = [savable(track), ...this.tracks.filter((t) => t.id !== track.id)].slice(0, this.max);
        try {
            fs.writeFileSync(this.file + ".tmp", JSON.stringify(this.tracks));
            fs.renameSync(this.file + ".tmp", this.file);
        } catch { /* best-effort: history must never stop playback */ }
    }
}
