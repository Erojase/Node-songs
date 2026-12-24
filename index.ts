import fs from "fs";
import path from "path";
import { Input } from "./input";
import { startHotkeys } from "./hotkeys";
import { Menu } from "./menu";
import { mpvBin } from "./mpv";
import { Player } from "./player";
import { Playlist } from "./playlist";
import { Fetcher } from "./fetcher";
import { Settings } from "./settings";
import { dataDir } from "./paths";
import { startNowPlaying } from "./platform/nowplaying";

async function main() {
    if (!fs.existsSync(mpvBin())) {
        console.error("mpv not found. Run: bash utils/resourceProvision.sh");
        process.exit(1);
    }
    const input = new Input();
    input.init();

    const settings = new Settings();
    const fetcher = new Fetcher({ settings });
    let menu: Menu | undefined;
    let nowPlaying: { update(): void } | undefined;
    const player = new Player({ onChange: () => { menu?.refresh(); nowPlaying?.update(); }, onError: (msg) => menu?.setToast(`Error: ${msg}`, "error"), fetcher, settings });
    // OS media controls, through the platform's external helper (optional).
    nowPlaying = startNowPlaying(player, () => menu?.next());

    // Global (other-app-focused) controls. Optional: failures are written to hotkeys.log, never to the raw-mode terminal.
    startHotkeys(player);

    menu = new Menu(player, new Playlist(player), input, settings, undefined, path.join(dataDir, "temp", "queue.json"));
    await menu.run();
}

main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
});
