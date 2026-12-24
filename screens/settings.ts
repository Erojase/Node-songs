import { KEYS } from "../keys";
import type { Settings } from "../settings";
import { truncate } from "../ui";
import type { ScreenContext } from "./screen";

export class SettingsScreen {

    constructor(private readonly ctx: ScreenContext, private readonly settings: Settings) {}

    async run(): Promise<void> {
        type NumDef = { kind: 'number'; key: 'cacheSizeMb' | 'cacheAgeDays' | 'streamTtlHours'; label: string; unit: string; hint: string };
        type BoolDef = { kind: 'boolean'; key: 'progressive' | 'radio'; label: string };
        type Def = NumDef | BoolDef;
        const defs: Def[] = [
            { kind: 'number',  key: 'cacheSizeMb',    label: 'Audio cache cap',      unit: 'MB',    hint: '0 = unlimited' },
            { kind: 'number',  key: 'cacheAgeDays',   label: 'Cache age limit',      unit: 'days',  hint: '0 = off'       },
            { kind: 'number',  key: 'streamTtlHours', label: 'Stream URL TTL',       unit: 'hours', hint: ''              },
            { kind: 'boolean', key: 'progressive',    label: 'Progressive playback'                                       },
            { kind: 'boolean', key: 'radio',          label: 'Radio when queue ends'                                      },
        ];
        const t = this.ctx.theme;
        let cursor = 0;
        for (;;) {
            this.ctx.show({
                crumb: 'settings',
                body: () => {
                    const cols = process.stdout.columns || 80;
                    const labelW = Math.max(...defs.map(d => d.label.length));
                    return ['', ...defs.map((d, i) => {
                        const valStr = d.kind === 'boolean'
                            ? (this.settings.get(d.key) ? t.ok('on') : t.dim('off'))
                            : `${this.settings.get(d.key)} ${t.dim(d.unit)}` + (d.hint ? `  ${t.dim(d.hint)}` : '');
                        const row = `${d.label.padEnd(labelW)}  ${valStr}`;
                        return i === cursor
                            ? `  ${t.accent('▸')} ${t.accent(t.bold(truncate(row, cols - 6)))}`
                            : `    ${truncate(row, cols - 6)}`;
                    })];
                },
                help: () => [['↑↓', 'move'], ['enter', 'edit / toggle'], ['esc', 'back']],
            });
            const key = await this.ctx.key();
            if (key.name === KEYS.ESCAPE) return;
            if (key.name === KEYS.UP) cursor = Math.max(0, cursor - 1);
            else if (key.name === KEYS.DOWN) cursor = Math.min(defs.length - 1, cursor + 1);
            else if (key.name === KEYS.ENTER) {
                const d = defs[cursor];
                if (d.kind === 'boolean') {
                    this.settings.set(d.key, !this.settings.get(d.key));
                } else {
                    const raw = await this.ctx.prompt(`${d.label} (${d.unit}, current: ${this.settings.get(d.key)})`);
                    if (raw) {
                        const n = parseInt(raw, 10);
                        if (!isNaN(n) && n >= 0) this.settings.set(d.key, n);
                        else this.ctx.setToast('Invalid: enter a whole number ≥ 0', 'error');
                    }
                }
            }
        }
    }
}
