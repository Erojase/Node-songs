import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Playlist } from '../playlist';
import { Resolver } from '../resolver';
import { YoutubeiSource } from '../sources/youtubei';

(async () => {
    const source = new YoutubeiSource(['ANDROID_VR']);
    const searched: string[] = [];
    const loaded: string[] = [];
    (source as any).yt = Promise.resolve({
        search: async (q: string) => {
            searched.push(q);
            return {
                results: [
                    { type: 'Channel', id: 'nope' },
                    { type: 'Video', video_id: 'aaa', title: { text: 'First' }, author: { name: 'Band' }, duration: { seconds: 200 } },
                    { type: 'Video', id: 'bbb', title: { text: 'Second' } },
                    { type: 'Video', id: 'ccc', title: { text: 'Third' } },
                ],
            };
        },
        getBasicInfo: async (id: string) => { loaded.push(id); return { basic_info: {}, streaming_data: { adaptive_formats: [] } }; },
    });

    assert.deepEqual(await source.searchMany('song', 2), [
        { id: 'aaa', title: 'First', artist: 'Band', durationSec: 200 },
        { id: 'bbb', title: 'Second', artist: undefined, durationSec: undefined },
    ]);

    // a picked result (watch URL) loads that exact video without searching again
    searched.length = 0;
    await assert.rejects(source.search('https://www.youtube.com/watch?v=AbC-_123xyz'), /AbC-_123xyz/);
    assert.deepEqual(searched, []);
    assert.deepEqual(loaded, ['AbC-_123xyz']);

    // saving a picked result keeps its URL instead of searching by name
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'search-check-'));
    const playlist = new Playlist({ searchUrl: async () => assert.fail('searched again') } as any, dir);
    assert.equal(await playlist.AddSong('mix', 'First', 'https://www.youtube.com/watch?v=aaa'), true);
    assert.deepEqual(playlist.GetSongs('mix'), [{ name: 'First', link: 'https://www.youtube.com/watch?v=aaa' }]);
    fs.rmSync(dir, { recursive: true, force: true });
    // a watch URL never resolves to another source's text-search guess
    const other = { name: 'other', search: async () => ({ source: 'other', id: '1', title: 'x', webUrl: 'https://x' }) };
    const resolver = new Resolver({ full: [{ source: other, hedgeMs: 0 }], lastResort: [{ source: other, hedgeMs: 0 }] });
    await assert.rejects(resolver.resolve('https://www.youtube.com/watch?v=aaa'), /No source/);
    console.log('search-check ok');
})().catch((e) => { console.error(e); process.exit(1); });
