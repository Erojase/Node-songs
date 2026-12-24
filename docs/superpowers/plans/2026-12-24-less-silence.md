# Less Silence Before Playback Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Shortest possible silence between picking a song and hearing it.

**Architecture:** Keep the preview + crossfade path. Make sure the preview is never given up on or delayed: it waits for the pending resolve, starts at once, and is also used when the queue skips to a song that is still being prepared.

**Tech Stack:** TypeScript, Node 22, mpv, `node:assert` check scripts.

**Spec:** none. Source is the benchmark in `temp/playback.log` (2026-12-24): a resolve of 2.64 s missed the preview, first audio at 13.15 s. A resolve of 1.75 s got the preview, first audio at 2.21 s.

## Global Constraints

- No new dependencies.
- Tests use volume 0 and no live YouTube requests.
- `onFinish` fires only on a natural end.
- One download per id (`Fetcher.ensureFile` already dedupes; keep it).
- `npm test` passes after every task.

## Review Focus

- Resolve fails while the preview waits on it: `playQuery` rejects once, no unhandled rejection.
- Full file ready before the preview chunk: full plays, preview never starts.
- Preview chunk request hangs: full file still starts as soon as it is ready.
- Song replaced while preview waits: nothing from the old request plays.
- Skip to a song whose look-ahead is mid-download: no second download, `onFinish` once.

---

### Task 1: Preview waits for the resolve

**Files:**
- Modify: `fetcher.ts` (`Fetcher.preview`)
- Test: `scripts/fetcher-check.ts`

**Interfaces:**
- Produces: `Fetcher.preview(keyword: string): Promise<{ track: Track; file: string } | undefined>` (unchanged signature, never rejects, now settles only after the resolve settles).

- [ ] **Step 1: Write the failing test** (after the existing partial-source block)

```ts
// a resolve slower than the old 600ms cap still yields a preview
const slowSrc: Source = { name: 'partial', search: async (q) => { await new Promise(r => setTimeout(r, 900)); return partialSrc.search(q); } };
const sf = new Fetcher({ cacheDir: path.join(tmp, 'c4'), resolver: new Resolver({ full: [{ source: slowSrc, hedgeMs: 0 }] }) });
const resolving = sf.resolve('slow song');
assert.ok(await sf.preview('slow song'), 'preview waits for a pending resolve');
await resolving;
```

- [ ] **Step 2: Run** `npx tsx scripts/fetcher-check.ts`. Expected: FAIL `preview waits for a pending resolve`.
- [ ] **Step 3: Implement.** In `preview`, replace the cache lookup plus 600 ms race with `const resolved = await this.resolve(keyword).catch(() => undefined);`. `resolve` already dedupes pending calls and reads the cache. Change the `preview:none` reason `resolve_pending` to `resolve_failed`.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `fix: preview waits for a pending resolve`

### Task 2: Ask for the preview at once, never let it block the full file

**Files:**
- Modify: `player.ts` (`playQuery`, `previewDelayMs` default)
- Test: `scripts/preview-check.ts`
- Modify: `CLAUDE.md` (the `Player` bullet: "within `previewDelayMs` (1.5s)")

**Interfaces:**
- Consumes: Task 1 `preview` (can now take as long as the resolve).

- [ ] **Step 1: Write the failing test** (new case in `main`)

```ts
// (m) a preview that never settles does not hold back a ready full file
{
    const f = fake(undefined);
    f.preview = () => new Promise(() => {});
    const p = mk(f);
    const pr = p.playQuery({ keyword: 'm' }, () => {});
    await sleep(300); f.release(full2);
    await until(() => alive(full2), 'full starts although the preview hangs', 2000);
    await pr;
    p.pause();
    await kill(full2);
}
```

- [ ] **Step 2: Run** `npx tsx scripts/preview-check.ts`. Expected: FAIL `full starts although the preview hangs`.
- [ ] **Step 3: Implement.** Race `this.fetcher.preview?.(q)` against `outcome` (`outcome` mapping to `undefined`), so a settled full result goes to `startFull`. Change the default `previewDelayMs` from `1500` to `0`. A cached file still wins, because its promises settle before a 0 ms timer.
- [ ] **Step 4: Run** the same command. Expected: `preview-check OK`.
- [ ] **Step 5: Commit** `fix: request the preview immediately`

### Task 3: Fresh stream URL for the preview of an old cache entry

A search cache entry older than `streamTtlHours` has no `streamUrl`. If its audio file was evicted, there is no preview and the user waits about 10 s for yt-dlp.

**Files:**
- Modify: `fetcher.ts` (`Fetcher.preview`)
- Test: `scripts/fetcher-check.ts`

- [ ] **Step 1: Write the failing test**

```ts
// expired cache entry: the preview resolves a fresh URL
const cacheFile = path.join(tmp, 'c4', 'search-cache.v4.json');
const stored = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
stored['slow song'].at = 0;
fs.writeFileSync(cacheFile, JSON.stringify(stored));
fs.readdirSync(path.join(tmp, 'c4')).filter(n => n.startsWith('preview-')).forEach(n => fs.rmSync(path.join(tmp, 'c4', n)));
const old = new Fetcher({ cacheDir: path.join(tmp, 'c4'), resolver: new Resolver({ full: [{ source: partialSrc, hedgeMs: 0 }] }) });
assert.ok(await old.preview('slow song'), 'expired entry still gets a preview');
```

- [ ] **Step 2: Run** `npx tsx scripts/fetcher-check.ts`. Expected: FAIL `expired entry still gets a preview`.
- [ ] **Step 3: Implement.** In `preview`, when `resolved.partial && !resolved.streamUrl` and no `preview-<id>` file is cached, take `streamUrl` and `streamHeaders` from `await this.resolver.resolve(keyword)`, only if that hit is `partial` and has the same id.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `fix: preview for expired cache entries`

### Task 4: Preview when skipping to a song still being prepared

Today `Queue.start` awaits the look-ahead download in silence.

**Files:**
- Modify: `queue.ts` (`start`)
- Test: `scripts/queue-check.ts`

- [ ] **Step 1: Write the failing test**

```ts
// skipping to a song that is still being prepared uses playQuery (preview), not a silent wait
{
    const f = fake(100);
    const viaQuery: string[] = [];
    const playQuery = f.player.playQuery;
    f.player.playQuery = (item, onFinish) => { viaQuery.push(item.keyword ?? item.id!); return playQuery(item, onFinish); };
    const q = new Queue(f.player, () => { }, () => { });
    q.add("a"); q.add("b");
    await sleep(150); // "a" plays, "b" is mid-prepare
    q.next();
    await sleep(250);
    assert.deepStrictEqual(viaQuery, ["a", "b"]);
    assert.deepStrictEqual(f.log.played, ["a", "b"]);
}
```

- [ ] **Step 2: Run** `npx tsx scripts/queue-check.ts`. Expected: FAIL, `viaQuery` is `["a"]`.
- [ ] **Step 3: Implement.** In `start`, take the await-job branch only when `item.job && item.state !== "preparing"`. Otherwise use the existing `playQuery` branch. The fake counts a second `prepare`; the real `Fetcher` dedupes the resolve and the download.
- [ ] **Step 4: Run** `npm test`. Expected: all checks pass.
- [ ] **Step 5: Commit** `fix: preview when skipping to a song still preparing`

---

## Verify

Clear `temp/`, play the benchmark song, read `temp/playback.log`. Expected: `resolve:start` to first `mpv:spawn` is about resolve time plus 0.5 s (run 1 would drop from 13.15 s to about 3.1 s).

## Not covered

- A non-partial winner (SoundCloud, yt-dlp) still has no preview. `SOUNDBOUND_PROGRESSIVE=1` helps only for non-HLS range sources.
- The resolve itself (1.75 to 2.64 s) is now most of the wait.
