// Which of the processes this check spawned are still running. An OS lookup (PowerShell on Windows)
// would block the event loop that the player under test times its crossfades on.
import { ChildProcess } from 'child_process';
import { subscribe } from 'diagnostics_channel';

const children: ChildProcess[] = [];
subscribe('child_process', message => { children.push((message as { process: ChildProcess }).process); });

/** Pids of live children whose command line matches. */
export function pids(pattern: string | RegExp): string[] {
    return children.filter(c => {
        if (c.pid === undefined || c.exitCode !== null || c.signalCode !== null) return false;
        const line = c.spawnargs.join(' ');
        return typeof pattern === 'string' ? line.includes(pattern) : pattern.test(line);
    }).map(c => String(c.pid));
}

export function killAll(pattern: string): void {
    for (const pid of pids(pattern)) {
        try { process.kill(Number(pid), 'SIGKILL'); } catch { /* already gone */ }
    }
}
