// Headless entry point for the GUI: commands on stdin, events on stdout (see engine-core.ts).
// stdout carries protocol lines only, so everything else that logs goes to stderr.
console.log = console.info = console.debug = console.error;

import fs from "fs";
import path from "path";
import { createInterface } from "readline";
import { Covers } from "./covers";
import { createEngine, type EngineEvent } from "./engine-core";
import { Fetcher } from "./fetcher";
import { History } from "./history";
import { LyricsClient } from "./lyrics";
import { mpvBin } from "./mpv";
import { startNowPlaying } from "./platform/nowplaying";
import { dataDir } from "./paths";
import { Player, PlayerState } from "./player";
import { Plays } from "./plays";
import { Playlist } from "./playlist";
import { Settings } from "./settings";
import { searchYoutube } from "./sources";
import { youtubePlaylist, youtubeRelated } from "./sources/youtube-ytdlp";

function main() {
    if (!fs.existsSync(mpvBin())) {
        process.stdout.write(JSON.stringify({ event: "error", message: "mpv not found" }) + "\n");
        process.exitCode = 1;
        return;
    }
    // process.exit (not a signal death) runs the handlers that kill mpv and the helpers
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => process.exit(0));
    process.stdout.on("error", () => process.exit(0)); // the GUI is gone

    const send = (e: EngineEvent) => process.stdout.write(JSON.stringify(e) + "\n");
    const settings = new Settings();
    const fetcher = new Fetcher({ settings });
    let engine: ReturnType<typeof createEngine> | undefined;
    let nowPlaying: { update(): void } | undefined;
    const player = new Player({ onChange: () => { engine?.publish(); nowPlaying?.update(); }, onError: (message) => send({ event: "error", message }), fetcher, settings });
    nowPlaying = startNowPlaying(player, () => void engine?.handle('{"cmd":"next"}'));
    engine = createEngine({
        player,
        playlists: new Playlist(player),
        search: searchYoutube,
        covers: new Covers((link, file) => send({ event: "cover", link, path: file })),
        lyrics: new LyricsClient(),
        send,
        settings,
        history: new History(),
        related: youtubeRelated,
        plays: new Plays(),
        queueFile: path.join(dataDir, "temp", "queue.json"),
        youtubePlaylist,
    });

    createInterface({ input: process.stdin })
        .on("line", (line) => void engine.handle(line))
        .on("close", () => process.exit(0));
    setInterval(() => { if (player.state === PlayerState.Playing) engine.publish(); }, 250);
    setInterval(() => engine.tick(), 1000);
    engine.publish();
}

main();
