import path from "path";
import { GlobalKeyboardListener } from "node-global-key-listener";
import { Input } from "./input";
import { KEYS } from "./keys";
import { Menu } from "./menu";
import { appDir } from "./paths";
import { Player } from "./player";
import { Playlist } from "./playlist";

async function main() {
    const input = new Input();
    input.init();

    let menu: Menu | undefined;
    const player = new Player({ onChange: () => menu?.refresh() });

    // Global media key. Optional: without the OS permission (macOS Accessibility) the app still works.
    // Packaged build: the native key server is shipped in resources/ (the library can't find it inside the bundle).
    const packaged = appDir !== __dirname;
    new GlobalKeyboardListener(packaged ? { mac: { serverPath: path.join(appDir, "resources", "MacKeyServer") } } : undefined)
        .addListener((e) => {
            if (e.state === "UP" && e.rawKey?._nameRaw === KEYS.play_pause) player.play_pause();
        })
        .catch(() => { });

    menu = new Menu(player, new Playlist(player), input);
    await menu.run();
}

main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
});
