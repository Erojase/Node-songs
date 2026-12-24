import fs from 'fs';
import path from 'path';
import { dataDir } from './paths';

export interface SettingsData {
    cacheSizeMb: number;      // audio file cap in MB; 0 = unlimited
    cacheAgeDays: number;     // delete files older than N days on startup; 0 = off
    streamTtlHours: number;   // how long stream URLs in the search cache are trusted
    progressive: boolean;     // pipe playback while downloading
    volume: number;           // 0-100, restored on the next launch
    radio: boolean;           // continue with related songs when the queue runs out
}

const DEFAULTS: SettingsData = {
    cacheSizeMb: 500,
    cacheAgeDays: 30,
    streamTtlHours: 1,
    progressive: false,
    volume: 100,
    radio: false,
};

const FILE = path.join(dataDir, 'settings.json');

export class Settings {
    private data: SettingsData;

    constructor() {
        try { this.data = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; }
        catch { this.data = { ...DEFAULTS }; }
    }

    get<K extends keyof SettingsData>(key: K): SettingsData[K] { return this.data[key]; }

    set<K extends keyof SettingsData>(key: K, value: SettingsData[K]): void {
        this.data[key] = value;
        try { fs.writeFileSync(FILE, JSON.stringify(this.data, null, 2)); } catch { /* best-effort */ }
    }

    snapshot(): Readonly<SettingsData> { return { ...this.data }; }
}
