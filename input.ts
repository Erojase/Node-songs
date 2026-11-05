import readline from "readline";
import { KEYS } from "./keys";

export interface Key {
    name: string; // readline key name ("left", "return", "a", ...), "" when unnamed
    ch: string;   // printable character, "" for non-printable keys
}

export class Input {

    // keystrokes that arrive while nobody is waiting (fast typing, paste) are queued, not dropped
    private queue: Key[] = [];
    private waiter: ((k: Key) => void) | undefined;

    /** Puts the terminal in raw mode. Call once, explicitly: needs an interactive TTY. */
    public init() {
        const stdin = process.stdin;
        if (!stdin.isTTY) throw new Error("An interactive terminal is required");
        readline.emitKeypressEvents(stdin);
        stdin.setRawMode(true);
        stdin.resume();
        stdin.on("keypress", (ch: string | undefined, key: readline.Key | undefined) => {
            if (key?.ctrl && key.name === "c") process.exit();
            const printable = !!ch && ch.length === 1 && ch >= " " && !key?.ctrl && !key?.meta;
            this.push({ name: key?.name ?? "", ch: printable ? ch! : "" });
        });
        process.on("exit", () => stdin.isTTY && stdin.setRawMode(false));
    }

    private push(k: Key) {
        if (this.waiter) {
            const w = this.waiter;
            this.waiter = undefined;
            w(k);
        } else {
            this.queue.push(k);
        }
    }

    public getKey(): Promise<Key> {
        const k = this.queue.shift();
        if (k) return Promise.resolve(k);
        return new Promise((resolve) => { this.waiter = resolve; });
    }

    /** Reads a line, echoing as typed. Escape cancels and returns "". */
    public async getWord(): Promise<string> {
        let word = "";
        for (;;) {
            const { name, ch } = await this.getKey();
            if (name === KEYS.ENTER || name === "enter") break;
            if (name === KEYS.ESCAPE) { word = ""; break; }
            if (name === "backspace") {
                if (word) {
                    word = word.slice(0, -1);
                    process.stdout.write("\b \b");
                }
            } else if (ch) {
                word += ch;
                process.stdout.write(ch);
            }
        }
        process.stdout.write("\n");
        return word.trim();
    }
}
