import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import { createInterface } from "readline";
import { appDir } from "../paths";
import { log } from "../log";
import type { Player } from "../player";

/**
 * OS "now playing" integration lives in an external helper per platform, in resources/.
 * Protocol: JSON NowPlayingState lines on its stdin; `play|pause|toggle|next|seek <s>` lines on its stdout.
 * A new OS needs a helper under platform/<os>/ and an entry here.
 */
export const HELPERS: Partial<Record<NodeJS.Platform, string>> = {
    darwin: "soundbound-nowplaying",
};

export interface NowPlayingState {
    state: "playing" | "paused" | "stopped";
    title?: string;
    artist?: string;
    duration?: number;
    position?: number;
}

type PlayerLike = Pick<Player, "state" | "currentTrack" | "position" | "duration" | "play_pause" | "pause" | "resume" | "seek">;

export function snapshot(player: PlayerLike): NowPlayingState {
    const track = player.currentTrack;
    // 0 = Idle, 2 = Playing (PlayerState); not imported so this file does not load the player.
    if (player.state === 0 || !track) return { state: "stopped" };
    return {
        state: player.state === 2 ? "playing" : "paused",
        title: track.title,
        artist: track.artist,
        duration: player.duration,
        position: player.position,
    };
}

export function dispatch(line: string, player: PlayerLike, next: () => void): void {
    const [command, arg] = line.trim().split(" ");
    if (command === "play") player.resume();
    else if (command === "pause") player.pause();
    else if (command === "toggle") player.play_pause();
    else if (command === "next") next();
    else if (command === "seek" && Number.isFinite(Number(arg))) player.seek(Number(arg));
}

/** Starts this OS's helper. Optional: without one, `update` does nothing and playback is unaffected. */
export function startNowPlaying(player: PlayerLike, next: () => void): { update(): void } {
    const name = HELPERS[process.platform];
    const file = name && path.join(appDir, "resources", name);
    if (!file || !fs.existsSync(file)) return { update() { } };

    const helper = spawn(file, [], { stdio: ["pipe", "pipe", "ignore"] });
    let alive = true;
    const gone = (why: string) => { if (alive) log("nowplaying:gone", { why }); alive = false; };
    helper.on("error", (e) => gone(e.message));
    helper.on("exit", (code) => gone(`exit ${code}`));
    helper.stdin.on("error", (e) => gone(e.message));
    createInterface({ input: helper.stdout }).on("line", (line) => dispatch(line, player, next));
    process.on("exit", () => helper.kill());

    return { update() { if (alive) helper.stdin.write(JSON.stringify(snapshot(player)) + "\n"); } };
}
