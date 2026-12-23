/**
 * Live smoke test for the newly wired open/keyless sources.
 * Requires LIVE=1 to run (hits real APIs). Not part of the offline npm test chain.
 * Usage: LIVE=1 npx tsx scripts/sources-check.ts
 */
import assert from 'assert';
import { DeezerPreviewSource } from '../sources/deezer';
import { FunkwhaleSource } from '../sources/funkwhale';
import { ItunesPreviewSource } from '../sources/itunes';
import { OpenverseSource } from '../sources/openverse';

if (!process.env.LIVE) {
    console.log('sources-check skipped (set LIVE=1 to run)');
    process.exit(0);
}

async function check(label: string, fn: () => Promise<unknown>) {
    process.stdout.write(`  ${label} ... `);
    try {
        await fn();
        console.log('ok');
    } catch (e) {
        console.log('FAIL');
        throw e;
    }
}

async function main() {
    const q = 'miles davis';

    await check('DeezerPreviewSource', async () => {
        const hit = await new DeezerPreviewSource().search(q);
        assert.ok(hit, 'no result');
        assert.ok(hit.streamUrl, 'missing streamUrl');
        assert.ok(hit.title, 'missing title');
        assert.strictEqual(hit.durationSec, 30);
    });

    await check('ItunesPreviewSource', async () => {
        const hit = await new ItunesPreviewSource().search(q);
        assert.ok(hit, 'no result');
        assert.ok(hit.streamUrl, 'missing streamUrl');
        assert.ok(hit.title, 'missing title');
        assert.strictEqual(hit.durationSec, 30);
    });

    await check('OpenverseSource', async () => {
        const hit = await new OpenverseSource().search('jazz piano');
        assert.ok(hit, 'no result');
        assert.ok(hit.streamUrl, 'missing streamUrl');
        assert.ok(hit.title, 'missing title');
    });

    await check('FunkwhaleSource', async () => {
        const hit = await new FunkwhaleSource().search('jazz');
        assert.ok(hit, 'no result');
        assert.ok(hit.streamUrl, 'missing streamUrl');
        assert.ok(hit.title, 'missing title');
    });

    console.log('sources-check OK');
}

main().catch((e) => { console.error(e); process.exit(1); });
