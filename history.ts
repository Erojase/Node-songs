import fs from "fs";
import path from "path";
import type { Track } from "./fetcher";
import { appDir } from "./paths";

/** Recently played songs, newest first, one entry per song. */
export class History {
    private tracks: Track[] = [];

    constructor(private readonly file: string = path.join(appDir, "history.json"), private readonly max = 100) {
        try {
            const data: unknown = JSON.parse(fs.readFileSync(file, "utf-8"));
            if (Array.isArray(data)) this.tracks = data.filter((t) => typeof t?.id === "string" && typeof t.title === "string");
        } catch { /* none yet, or unreadable: start empty */ }
    }

    list(): readonly Track[] { return this.tracks; }

    add({ id, title, artist, durationSec, webUrl, source, query }: Track): void {
        // cached songs may have lost their page URL; without one an evicted file cannot be downloaded again
        if (!webUrl && (!source || source === "youtube") && /^[\w-]{11}$/.test(id)) webUrl = `https://www.youtube.com/watch?v=${id}`;
        // stream URLs are left out on purpose: they expire
        this.tracks = [{ id, title, artist, durationSec, webUrl, source, query }, ...this.tracks.filter((t) => t.id !== id)].slice(0, this.max);
        try {
            fs.writeFileSync(this.file + ".tmp", JSON.stringify(this.tracks));
            fs.renameSync(this.file + ".tmp", this.file);
        } catch { /* best-effort: history must never stop playback */ }
    }
}
