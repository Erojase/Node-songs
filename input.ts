import readline from "readline";
import { KEYS } from "./keys";

export interface Key {
    name: string; // readline key name ("left", "return", "a", ...), "" when unnamed
    ch: string;   // printable character, "" for non-printable keys
    ctrl?: boolean;
}

export class Input {

    // keystrokes that arrive while nobody is waiting (fast typing, paste) are queued, not dropped
    private queue: Key[] = [];
    private waiter: ((k: Key) => void) | undefined;

    /** Puts the terminal in raw mode. Call once, explicitly: needs an interactive TTY. */
    public init() {
        const stdin = process.stdin;
        if (!stdin.isTTY) throw new Error("An interactive terminal is required");
        // a lone Esc is held until this timeout, in case it starts an arrow sequence (default 500ms)
        readline.emitKeypressEvents(stdin, { escapeCodeTimeout: 50 } as unknown as readline.Interface);
        stdin.setRawMode(true);
        stdin.resume();
        stdin.on("keypress", (ch: string | undefined, key: readline.Key | undefined) => {
            if (key?.ctrl && key.name === "c") process.exit();
            const printable = !!ch && ch.length === 1 && ch >= " " && !key?.ctrl && !key?.meta;
            this.push({ name: key?.name ?? "", ch: printable ? ch! : "", ctrl: !!key?.ctrl });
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

    /**
     * Reads a line. Escape cancels and returns "". With `onChange` the caller draws the text
     * (called with the current text after every edit); without it the text is echoed to stdout.
     */
    public async getWord(onChange?: (text: string) => void): Promise<string> {
        let word = "";
        const set = (w: string, echo: string) => {
            word = w;
            if (onChange) onChange(word);
            else if (echo) process.stdout.write(echo);
        };
        for (;;) {
            const { name, ch, ctrl } = await this.getKey();
            if (name === KEYS.ENTER || name === "enter") break;
            if (name === KEYS.ESCAPE) { word = ""; break; }
            if (name === KEYS.BACKSPACE) {
                if (word) set(word.slice(0, -1), "\b \b");
            } else if (ctrl && name === "u") {
                set("", "");
            } else if (ch) {
                set(word + ch, ch);
            }
        }
        if (!onChange) process.stdout.write("\n");
        return word.trim();
    }
}
