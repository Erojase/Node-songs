import type { History } from "../history";
import type { Queue } from "../queue";
import type { ScreenContext } from "./screen";
import type { Pickers, PlaylistsScreen } from "./playlists";

export class HistoryScreen {

    constructor(private readonly ctx: ScreenContext, private readonly history: History,
        private readonly queue: Queue, private readonly ui: Pickers, private readonly playlists: PlaylistsScreen) {}

    async run(): Promise<void> {
        let at: number | undefined = 0;
        for (;;) {
            // a snapshot: a song starting meanwhile must not move the rows under the cursor
            const tracks = [...this.history.list()];
            const rows = tracks.map((t) => `${t.title}${t.artist ? ` · ${t.artist}` : ""}`);
            at = await this.ui.select("History", rows, undefined, "choose", at);
            if (at === undefined) return;
            const track = tracks[at];
            const action = await this.ui.select(track.title, ["Play again", "Add to playlist"]);
            this.ctx.setToast();
            if (action === 0) this.queue.playNow(track.title, undefined, track);
            // only a YouTube URL can be saved in a playlist; other sources are searched by title
            if (action === 1) await this.playlists.addSongTo(track.title, track.webUrl?.includes("watch?v=") ? track.webUrl : undefined);
        }
    }
}
