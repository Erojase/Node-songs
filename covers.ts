// Song covers for the GUI: YouTube thumbnails, kept on disk.
import fs from "fs";
import path from "path";
import { parseLink } from "./links";
import { dataDir } from "./paths";

interface Options {
    dir?: string;
    fetcher?: (url: string, init: RequestInit) => Promise<Response>;
    maxFiles?: number; // on disk, and per session
    maxBytes?: number; // per cover; a real one is about 10 KB
    retryMs?: number;
}

const PARALLEL = 4;

export class Covers {
    private readonly dir: string;
    private readonly fetcher: NonNullable<Options["fetcher"]>;
    private readonly maxFiles: number;
    private readonly maxBytes: number;
    private readonly retryMs: number;
    private readonly asked = new Map<string, number>(); // by link: when it may be asked for again
    private readonly used = new Set<string>(); // file names the GUI may be showing
    private readonly waiting: string[] = [];
    private running = 0;

    /** `found` is called when the cover of a wanted link is on disk. */
    constructor(private found: (link: string, file: string) => void, opts: Options = {}) {
        this.dir = opts.dir ?? path.join(dataDir, "temp", "covers");
        this.fetcher = opts.fetcher ?? fetch;
        this.maxFiles = opts.maxFiles ?? 1000;
        this.maxBytes = opts.maxBytes ?? 200_000;
        this.retryMs = opts.retryMs ?? 60_000;
    }

    /** Returns at once and never throws, so it can be called at every mention of a song. */
    want(link: string | null | undefined): void {
        if (!link || (this.asked.get(link) ?? 0) > Date.now()) return;
        this.asked.set(link, Infinity);
        this.waiting.push(link);
        setImmediate(() => void this.work());
    }

    private async work() {
        if (this.running >= PARALLEL) return;
        this.running++;
        for (let link; (link = this.waiting.shift()) !== undefined;) {
            try {
                const file = await this.cover(link);
                if (file) this.found(link, file);
            } catch { // offline or a full disk: the GUI has a placeholder
                this.asked.set(link, Date.now() + this.retryMs);
            }
        }
        this.running--;
    }

    /** `undefined`: there is none, and asking again would not help. */
    private async cover(link: string): Promise<string | undefined> {
        // parseLink only lets a well-formed id through, so it is safe in a URL and in a file name
        const id = parseLink(link)?.video?.split("v=")[1];
        if (!id) return undefined;
        const name = `${id}.jpg`;
        // shortcut: later songs of a huge session keep the placeholder, evict what the GUI no longer shows if that happens
        if (!this.used.has(name) && this.used.size >= this.maxFiles) return undefined;
        this.used.add(name);
        const file = path.join(this.dir, name);
        const now = new Date();
        if (await fs.promises.utimes(file, now, now).then(() => true, () => false)) return file;
        try {
            const res = await this.fetcher(`https://i.ytimg.com/vi/${id}/mqdefault.jpg`, { signal: AbortSignal.timeout(8000) });
            if (res.status === 404) return undefined;
            if (!res.ok) throw new Error(`cover: HTTP ${res.status}`);
            const image = await this.read(res);
            await fs.promises.mkdir(this.dir, { recursive: true });
            await fs.promises.writeFile(file + ".part", image);
            await fs.promises.rename(file + ".part", file);
        } catch (e) {
            this.used.delete(name);
            throw e;
        }
        await this.evict();
        return file;
    }

    private async read(res: Response): Promise<Buffer> {
        const chunks: Uint8Array[] = [];
        let size = 0;
        for await (const chunk of res.body ?? []) {
            chunks.push(chunk);
            if ((size += chunk.length) > this.maxBytes) throw new Error("cover: too large"); // leaving the loop cancels the download
        }
        const image = Buffer.concat(chunks);
        if (image.readUIntBE(0, 3) !== 0xffd8ff) throw new Error("cover: not a JPEG");
        return image;
    }

    private async evict() {
        const names = (await fs.promises.readdir(this.dir)).filter((n) => !n.endsWith(".part"));
        if (names.length <= this.maxFiles) return;
        const old = await Promise.all(names.filter((n) => !this.used.has(n)).map(async (name) => {
            const file = path.join(this.dir, name);
            return { file, at: await fs.promises.stat(file).then((s) => s.mtimeMs, () => 0) };
        }));
        old.sort((a, b) => a.at - b.at);
        await Promise.all(old.slice(0, names.length - this.maxFiles).map(({ file }) => fs.promises.rm(file, { force: true })));
    }
}
