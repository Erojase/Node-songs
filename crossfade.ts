import { setTimeout as sleep } from 'timers/promises';
import { log } from './log';
import { Mpv } from './mpv';

const STEPS = 20;
const STEP_MS = 15;

export interface Crossfade {
    readonly incoming: Mpv;
    /** true: `from` killed, incoming at full volume. false: incoming killed, `from` untouched. */
    readonly done: Promise<boolean>;
    setVolume(volume: number): void;
    /** Kills incoming only. */
    cancel(): void;
}

/** Replace `from` with the same song from `source` without a gap: line up a muted second mpv, then ramp the volumes. */
export function crossfade(from: Mpv, source: string, volume: number): Crossfade {
    const start = from.position + 1; // mpv needs ~0.6s from spawn to sound
    const incoming = new Mpv(source, { volume: 0, start, paused: true });
    let over = false;
    let settle!: (ok: boolean) => void;
    const done = new Promise<boolean>(resolve => { settle = resolve; });

    const cancel = () => {
        if (over) return;
        over = true;
        incoming.kill();
        from.setVolume(volume); // the ramp may have lowered it
        settle(false);
    };
    incoming.onExit = cancel;

    const reaches = async (m: Mpv, seconds: number, deadline: number): Promise<boolean> => {
        while (!over && Date.now() < deadline) {
            const at = await m.readPosition(); // undefined until the file has loaded
            if (at !== undefined && at >= seconds) return true;
            await sleep(5);
        }
        return false;
    };
    const readOffset = async (): Promise<number | undefined> => {
        const [a, b] = await Promise.all([from.readPosition(), incoming.readPosition()]);
        return a === undefined || b === undefined ? undefined : b - a;
    };

    const align = async (): Promise<boolean> => {
        // a very late start would take longer to catch up by speed than a plain relaunch
        if (!await incoming.ready || from.position > start + 1) { log('swap:late', { from: from.position, start }); return false; }
        const deadline = Date.now() + 3000;
        if (!await reaches(from, start, deadline)) { log('swap:from-stalled', { from: from.position, start }); return false; }
        incoming.setPaused(false);
        if (!await reaches(incoming, start + 0.01, deadline)) { log('swap:incoming-stalled', { start }); return false; } // sounding, not just unpaused
        await sleep(150);
        let offset = await readOffset();
        for (let i = 0; i < 3 && !over && offset !== undefined && Math.abs(offset) >= 0.015; i++) {
            incoming.setSpeed(offset < 0 ? 1.5 : 0.5);
            await sleep(Math.abs(offset) * 2000);
            incoming.setSpeed(1);
            await sleep(200); // time-pos is unreliable right after a speed change
            offset = await readOffset();
        }
        if (over || offset === undefined) { log('swap:lost', { over, offset }); return false; }
        const offsetMs = Math.round(offset * 1000);
        if (Math.abs(offset) > 0.1) { log('swap:misaligned', { offsetMs }); return false; }
        log('swap:aligned', { offsetMs });
        return true;
    };

    void (async () => {
        if (!await align()) return cancel();
        for (let i = 1; i <= STEPS; i++) {
            if (over) return;
            incoming.setVolume(volume * i / STEPS);
            from.setVolume(volume * (1 - i / STEPS));
            await sleep(STEP_MS);
        }
        if (over) return;
        over = true;
        incoming.setVolume(volume); // it may have changed during the last step
        from.kill();
        settle(true);
    })();

    return { incoming, done, setVolume: v => { volume = v; }, cancel };
}
