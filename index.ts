import { Input } from "./input";
import { startHotkeys } from "./hotkeys";
import { Menu } from "./menu";
import { Player } from "./player";
import { Playlist } from "./playlist";

async function main() {
    const input = new Input();
    input.init();

    let menu: Menu | undefined;
    const player = new Player({ onChange: () => menu?.refresh() });

    // Global (other-app-focused) controls. Optional: failures are written to hotkeys.log, never to the raw-mode terminal.
    startHotkeys(player);

    menu = new Menu(player, new Playlist(player), input);
    await menu.run();
}

main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
});
