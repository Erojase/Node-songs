import assert from "assert";
import {
    activeLyricIndex, LyricsClient, LyricsRecord, parseLrc, rankLyrics,
} from "../lyrics";
import type { Track } from "../fetcher";

const parsed = parseLrc("\uFEFF[offset:100]\r\n[ar:Radiohead]\r\n[00:01.00][00:02.5] first line\r\n[00:04.25]second line\r\n[bad]ignored");
assert.deepStrictEqual(parsed, [
    { timeMs: 1100, text: "first line" },
    { timeMs: 2600, text: "first line" },
    { timeMs: 4350, text: "second line" },
]);
assert.strictEqual(activeLyricIndex(parsed, 1099), -1);
assert.strictEqual(activeLyricIndex(parsed, 1100), 0);
assert.strictEqual(activeLyricIndex(parsed, 3000), 1);
assert.strictEqual(activeLyricIndex(parsed, 8000), 2);

const track: Track = {
    id: "yt-1", title: "Creep", artist: "Radiohead", durationSec: 240,
    query: "radiohead creep",
};
const right: LyricsRecord = {
    id: 1, trackName: "Creep", artistName: "Radiohead", duration: 239,
    syncedLyrics: "[00:01.00]hello",
};
const wrong: LyricsRecord = {
    id: 2, trackName: "Creep (Live Cover)", artistName: "Unknown Band", duration: 190,
    syncedLyrics: "[00:01.00]different",
};
const ranked = rankLyrics(track, [wrong, right]);
assert.strictEqual(ranked[0].record.id, 1, "best metadata match ranks first");
assert.ok(!ranked.some(candidate => candidate.record.id === 2), "unrelated cover is filtered");

async function main() {
    const calls: { url: string; agent: string | null }[] = [];
    const client = new LyricsClient({
        baseUrl: "https://lyrics.example",
        fetcher: async (input, init) => {
            const url = String(input);
            calls.push({ url, agent: new Headers(init?.headers).get("user-agent") });
            if (url.includes("/api/get?")) return new Response("", { status: 404 });
            return Response.json([right]);
        },
    });
    const found = await client.lookup(track);
    assert.strictEqual(found[0].record.id, 1);
    assert.strictEqual(calls.length, 2, "metadata miss falls back to search");
    const exactUrl = new URL(calls[0].url);
    assert.strictEqual(exactUrl.searchParams.get("track_name"), "Creep");
    assert.strictEqual(exactUrl.searchParams.get("artist_name"), "Radiohead");
    assert.strictEqual(exactUrl.searchParams.get("duration"), "240");
    assert.match(calls[0].agent ?? "", /Soundbound.*github\.com/);
    assert.strictEqual(new URL(calls[1].url).searchParams.get("q"), "Radiohead Creep");

    const rateLimited = new LyricsClient({
        baseUrl: "https://lyrics.example",
        fetcher: async () => new Response("", { status: 429, headers: { "retry-after": "30" } }),
    });
    await assert.rejects(rateLimited.lookup(track), /retry after 30s/);
    console.log("lyrics-check OK");
}

main().catch(error => { console.error(error); process.exitCode = 1; });
