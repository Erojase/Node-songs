// Process lookup for the checks: pgrep, or its PowerShell equivalent on Windows.
import { execFileSync } from 'child_process';

/** Pids whose command line matches. A string is matched literally on Windows, pgrep reads it as a regex. */
export function pids(pattern: string | RegExp): string[] {
    const source = typeof pattern === 'string' ? pattern : pattern.source;
    try {
        const out = process.platform !== 'win32'
            ? execFileSync('pgrep', ['-f', source])
            // the pattern goes through the environment so PowerShell's own command line cannot match it
            : execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
                'Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -match $env:SB_PATTERN } | ForEach-Object { $_.ProcessId }'],
                { env: { ...process.env, SB_PATTERN: typeof pattern === 'string' ? source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : source } });
        return String(out).split(/\s+/).filter(Boolean);
    } catch { return []; } // pgrep exits 1 on no match
}

export function killAll(pattern: string): void {
    for (const pid of pids(pattern)) {
        try { process.kill(Number(pid), 'SIGKILL'); } catch { /* already gone */ }
    }
}
