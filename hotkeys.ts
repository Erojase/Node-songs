import fs from "fs";
import path from "path";
import { GlobalKeyboardListener } from "node-global-key-listener";
import type { IGlobalKeyEvent } from "node-global-key-listener";
import { appDir, dataDir } from "./paths";

/** Every plausible name for the media play/pause key (the mac table has none; win/x11 names are from the library tables). */
export const MEDIA_NAMES = ["VK_MEDIA_PLAY_PAUSE", "MEDIA_PLAY_PAUSE", "KEY_PLAYPAUSE", "KEY_PLAYCD", "KEY_PAUSECD", "kVK_MediaPlayPause", "MEDIA PLAY PAUSE", "PLAY_PAUSE"];
/** Fallback chord built only from keys the mac server does report. */
export const DEFAULT_BINDINGS = ["CTRL+ALT+SPACE"];

const MODS: Record<string, string[]> = {
    CTRL: ["LEFT CTRL", "RIGHT CTRL"], ALT: ["LEFT ALT", "RIGHT ALT"], SHIFT: ["LEFT SHIFT", "RIGHT SHIFT"], META: ["LEFT META", "RIGHT META"],
};
const norm = (s: string) => s.trim().toUpperCase();

type Binding = { mods: string[][]; key: string };
export function parseBinding(s: string): Binding {
    const parts = s.split("+").map(norm).filter(Boolean);
    const key = parts.pop() ?? "";
    return { key, mods: parts.map((m) => MODS[m] ?? [m]) };
}

export function matches(b: Binding, e: Pick<IGlobalKeyEvent, "name" | "rawKey">, isDown: Record<string, boolean> = {}): boolean {
    if (!b.key) return false;
    const names = [e.name, e.rawKey?._nameRaw, e.rawKey?.name].filter(Boolean).map((n) => norm(n as string));
    return names.includes(b.key) && b.mods.every((alts) => alts.some((a) => isDown[a]));
}

/** Builds the key-event handler: UP only, any binding matches, double fires within `gap` ms collapse into one. */
export function makeHandler(bindings: string[], fire: () => void, gap = 150, now: () => number = Date.now) {
    const parsed = [...MEDIA_NAMES, ...bindings].map(parseBinding);
    let last = -Infinity;
    return (e: IGlobalKeyEvent, isDown?: Record<string, boolean>) => {
        if (e.state !== "UP" || !parsed.some((b) => matches(b, e, isDown))) return;
        const t = now();
        if (t - last < gap) return;
        last = t;
        fire();
    };
}

/** Extra bindings: env HOTKEY_PLAY_PAUSE (comma list) > appDir/hotkeys.json {"play_pause": [...]} > default chord. */
export function loadBindings(): string[] {
    const env = process.env.HOTKEY_PLAY_PAUSE;
    if (env) return env.split(",").map((s) => s.trim()).filter(Boolean);
    try {
        const j = JSON.parse(fs.readFileSync(path.join(appDir, "hotkeys.json"), "utf8"));
        if (Array.isArray(j.play_pause)) return j.play_pause.map(String);
    } catch { /* no/invalid config: defaults */ }
    return DEFAULT_BINDINGS;
}

type Result = { stop(): void; status: "active" | "unavailable"; reason?: string };

export function startHotkeys(
    player: { play_pause(): void; seek?: (s: number) => void; position?: number },
    opts: { debug?: boolean } = {},
): Result {
    const debug = opts.debug ?? process.env.HOTKEY_DEBUG === "1";
    const logFile = path.join(dataDir, "hotkeys.log");
    const log = (msg: string) => { try { fs.appendFileSync(logFile, `${new Date().toISOString()} ${msg}\n`); } catch { /* ignore */ } };
    let gkl: GlobalKeyboardListener | undefined;
    const res: Result = { status: "active", stop() { gkl?.kill(); } };
    const fail = (reason: string) => { res.status = "unavailable"; res.reason = reason; log(`unavailable: ${reason}`); };
    const permMsg = "macOS denied the key tap: grant Accessibility/Input Monitoring to your terminal app (System Settings > Privacy & Security)";

    const handle = makeHandler(loadBindings(), () => player.play_pause());
    // Packaged build: the native key server is shipped in resources/ (the library can't find it inside the bundle).
    const packaged = appDir !== __dirname;
    const mac: { serverPath?: string; onError: (c: number | null) => void; onInfo: (m: string) => void } = {
        onError: (code) => fail(`key server exited (code ${code})${process.platform === "darwin" ? `; ${permMsg}` : ""}`),
        onInfo: (m) => { log(`server: ${m.trim()}`); if (/event tap/i.test(m)) fail(permMsg); },
    };
    if (packaged) mac.serverPath = path.join(appDir, "resources", "MacKeyServer");
    try {
        gkl = new GlobalKeyboardListener({ mac });
        gkl.addListener((e, isDown) => {
            if (debug) log(`${e.state} name=${e.name} _nameRaw=${e.rawKey?._nameRaw} vKey=${e.vKey}`);
            handle(e, isDown);
        }).catch((err) => fail(`key server failed to start: ${err instanceof Error ? err.message : err}`));
    } catch (err) {
        fail(`key listener unavailable: ${err instanceof Error ? err.message : err}`);
    }
    return res;
}
