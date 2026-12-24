// A screen module is a class in screens/ that takes a ScreenContext (plus its own dependencies)
// and has `run()`, which loops on `ctx.key()` and returns to go back. Menu builds one instance of each.

import type { Key } from "../input";
import type { Player } from "../player";
import type { makeTheme } from "../ui";

export type Help = [string, string][];
export interface Screen { crumb: string; body: () => string[]; help: () => Help }

export const SEEK = 5;

/** What Menu lends to a screen. */
export interface ScreenContext {
    theme: ReturnType<typeof makeTheme>;
    player: Player;
    /** Make `screen` the one being painted. */
    show(screen: Screen): void;
    paint(): void;
    /** Next key that no global shortcut consumed. */
    key(): Promise<Key>;
    seek(delta: number): void;
    prompt(label: string): Promise<string>;
    setToast(text?: string, kind?: "info" | "error"): void;
}
