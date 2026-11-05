// Pure rendering helpers for the terminal UI: theme, text measuring, bars, frame layout.
// Nothing here touches stdout or the player, so it is unit-tested in scripts/ui-check.ts.

export interface Theme {
    level: 0 | 1 | 2; // 0 = no colour, 1 = 256 colours, 2 = truecolor
    accent(s: string): string;
    accent2(s: string): string;
    dim(s: string): string;
    bold(s: string): string;
    ok(s: string): string;
    err(s: string): string;
    sel(s: string): string; // highlighted row / text cursor
}

// [r, g, b, 256-colour fallback]
const PALETTE = {
    accent: [255, 158, 100, 215],
    accent2: [122, 162, 247, 111],
    dim: [108, 112, 137, 244],
    ok: [158, 206, 106, 149],
    err: [247, 118, 142, 204],
} as const;

export function makeTheme(env: NodeJS.ProcessEnv = process.env, isTTY: boolean = !!process.stdout.isTTY): Theme {
    const off = ("NO_COLOR" in env && env.NO_COLOR !== "") || !isTTY || env.TERM === "dumb";
    const truecolor = /truecolor|24bit/i.test(env.COLORTERM ?? "");
    const level: 0 | 1 | 2 = off ? 0 : truecolor ? 2 : 1;
    const wrap = (open: string, s: string) => (level ? `\x1b[${open}m${s}\x1b[0m` : s);
    const fg = (c: readonly [number, number, number, number]) =>
        level === 2 ? `38;2;${c[0]};${c[1]};${c[2]}` : `38;5;${c[3]}`;
    return {
        level,
        accent: (s) => wrap(fg(PALETTE.accent), s),
        accent2: (s) => wrap(fg(PALETTE.accent2), s),
        dim: (s) => wrap(fg(PALETTE.dim), s),
        bold: (s) => wrap("1", s),
        ok: (s) => wrap(fg(PALETTE.ok), s),
        err: (s) => wrap(fg(PALETTE.err), s),
        sel: (s) => wrap("7", s),
    };
}

// ---- text measuring ----

const ESC_RE = /\x1b\[[0-9;?]*[A-Za-z]/y;

export function stripAnsi(s: string): string {
    return s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
}

function charWidth(cp: number): number {
    if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
    if ((cp >= 0x300 && cp <= 0x36f) || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0xfe00 && cp <= 0xfe0f)) return 0;
    if (
        (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) ||
        (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe6f) || (cp >= 0xff00 && cp <= 0xff60) ||
        (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1f64f) || (cp >= 0x1f900 && cp <= 0x1f9ff) ||
        (cp >= 0x20000 && cp <= 0x3fffd)
    ) return 2;
    return 1;
}

/** Display width in terminal cells (ANSI escapes ignored, CJK/emoji = 2). */
export function width(s: string): number {
    let w = 0;
    for (const ch of stripAnsi(s)) w += charWidth(ch.codePointAt(0)!);
    return w;
}

/** Cut to at most `max` cells, ending in "…" when something was dropped. Escapes are kept intact. */
export function truncate(s: string, max: number): string {
    if (max <= 0) return "";
    if (width(s) <= max) return s;
    let out = "", w = 0, i = 0, hadEsc = false;
    while (i < s.length) {
        ESC_RE.lastIndex = i;
        const m = ESC_RE.exec(s);
        if (m) { out += m[0]; i += m[0].length; hadEsc = true; continue; }
        const ch = String.fromCodePoint(s.codePointAt(i)!);
        const cw = charWidth(ch.codePointAt(0)!);
        if (w + cw > max - 1) break;
        out += ch; w += cw; i += ch.length;
    }
    return out + "…" + (hadEsc ? "\x1b[0m" : "");
}

/** Left and right text on one line (right side dropped if it does not fit). */
export function spread(left: string, right: string, cols: number): string {
    const room = cols - width(left) - width(right);
    if (room < 1) return truncate(left, cols);
    return left + " ".repeat(room) + right;
}

// ---- formatting ----

/** 75 -> "01:15", 3725 -> "1:02:05". Negative / NaN clamp to 00:00. */
export function formatTime(sec: number): string {
    const t = Number.isFinite(sec) && sec > 0 ? Math.floor(sec) : 0;
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    const p = (n: number) => String(n).padStart(2, "0");
    return h ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
}

/** Progress bar exactly `w` cells wide. `frac` undefined = unknown duration (no knob). */
export function progressBar(frac: number | undefined, w: number, theme: Theme): string {
    w = Math.max(1, w);
    if (frac === undefined || !Number.isFinite(frac)) return theme.dim("─".repeat(w));
    const knob = Math.round(Math.min(1, Math.max(0, frac)) * (w - 1));
    return theme.accent("━".repeat(knob) + "●") + theme.dim("─".repeat(w - 1 - knob));
}

/** 10-cell volume meter followed by the percentage, e.g. "▰▰▰▰▰▰▰▱▱▱  70%". */
export function volumeMeter(vol: number, theme: Theme): string {
    const v = Math.min(100, Math.max(0, Math.round(vol)));
    const on = Math.round(v / 10);
    return theme.accent2("▰".repeat(on)) + theme.dim("▱".repeat(10 - on)) + ` ${String(v).padStart(3)}%`;
}

const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
export const spinner = (tick: number) => SPIN[Math.abs(Math.floor(tick)) % SPIN.length];

/** key/description pairs -> one help line. */
export function helpLine(pairs: [string, string][], theme: Theme): string {
    return pairs.map(([k, d]) => `${theme.accent(k)} ${theme.dim(d)}`).join(theme.dim("  ·  "));
}

// ---- now playing bar ----

export interface NowInfo {
    title: string;              // "" = nothing playing
    mode: "playing" | "paused" | "loading" | "idle";
    position: number;
    duration?: number;
    volume: number;
    tick: number;               // animation frame counter
}

/** Two lines: title row and progress row, each at most `cols` cells. */
export function nowPlayingLines(n: NowInfo, cols: number, theme: Theme): [string, string] {
    const glyph = n.mode === "playing" ? theme.accent("▶")
        : n.mode === "paused" ? theme.accent2("❚❚")
        : n.mode === "loading" ? theme.accent(spinner(n.tick)) : theme.dim("■");
    const label = n.mode === "loading" ? "loading" : n.mode === "paused" ? "paused" : "";
    const state = label ? "  " + theme.dim(label) : "";
    const titleRoom = cols - 1 - width(glyph) - 2 - width(state);
    const title = n.title ? theme.bold(truncate(n.title, Math.max(1, titleRoom))) : theme.dim("Nothing playing");
    const line1 = truncate(` ${glyph}  ${title}${state}`, cols);

    const active = n.mode === "playing" || n.mode === "paused";
    const pos = active ? n.position : 0;
    const known = !!n.duration && n.duration > 0;
    const frac = known ? Math.min(1, pos / n.duration!) : undefined;
    const time = known ? `${formatTime(pos)} / ${formatTime(n.duration!)}` : formatTime(pos);
    const vol = volumeMeter(n.volume, theme);
    const fixed = 1 + width(time) + 2; // lead space + time + gap
    const wide = cols - fixed - 1 - width(vol) - 1;
    let line2: string;
    if (wide >= 8) {
        line2 = ` ${theme.dim(time)}  ${progressBar(frac, wide, theme)} ${vol}`;
    } else {
        const barW = cols - fixed;
        line2 = barW >= 4 ? ` ${theme.dim(time)}  ${progressBar(frac, barW, theme)}` : ` ${theme.dim(time)}`;
    }
    return [line1, truncate(line2, cols)];
}

// ---- frame layout ----

export interface Frame {
    cols: number;
    rows: number;
    theme: Theme;
    crumb: string;                         // right-aligned screen name in the header
    body: string[];
    toast?: { text: string; kind: "info" | "error" };
    bar: [string, string];                 // from nowPlayingLines
    help: string;
}

const HEAD = 3;   // title, rule, blank
const FOOT = 5;   // toast, rule, 2 bar lines, help

/** Rows available to a screen body. */
export const bodyRows = (rows: number) => Math.max(1, rows - HEAD - FOOT);

/** Builds a full frame as one string: home, every line cleared to its end, clear below. Never wider than `cols`. */
export function buildFrame(f: Frame): string {
    const { cols, rows, theme: t } = f;
    const rule = t.dim("─".repeat(cols));
    const head = spread(` ${t.accent(t.bold("♫ SOUNDBOUND"))}`, t.dim(f.crumb) + " ", cols);
    const toast = f.toast ? ` ${f.toast.kind === "error" ? t.err("✖ " + f.toast.text) : t.ok("● " + f.toast.text)}` : "";
    const room = bodyRows(rows);
    const body = f.body.slice(0, room);
    while (body.length < room) body.push("");
    const lines = [head, rule, "", ...body, toast, rule, f.bar[0], f.bar[1], ` ${f.help}`]
        .slice(0, rows)
        .map((l) => truncate(l, cols));
    return "\x1b[H" + lines.map((l) => l + "\x1b[K").join("\n") + "\x1b[J";
}
