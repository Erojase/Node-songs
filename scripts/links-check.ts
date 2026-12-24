import assert from "assert";
import { parseLink } from "../links";

const watch = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const list = "https://www.youtube.com/playlist?list=PL123_-a";

for (const text of [watch, "  https://youtu.be/dQw4w9WgXcQ?si=abc ", "youtu.be/dQw4w9WgXcQ", "m.youtube.com/watch?t=1&v=dQw4w9WgXcQ",
    "https://music.youtube.com/watch?v=dQw4w9WgXcQ", "https://youtube.com/shorts/dQw4w9WgXcQ", "HTTPS://WWW.YOUTUBE.COM/watch?v=dQw4w9WgXcQ"])
    assert.deepStrictEqual(parseLink(text), { video: watch, playlist: undefined }, text);

assert.deepStrictEqual(parseLink(list), { video: undefined, playlist: list });
assert.deepStrictEqual(parseLink(`${watch}&list=PL123_-a&index=2`), { video: watch, playlist: list });

// song names are searched, not parsed
for (const text of ["daft punk one more time", "AC/DC: Thunderstruck", "youtube.com song", "-x --exec"])
    assert.strictEqual(parseLink(text), undefined, text);

// other hosts, schemes and malformed ids never become a URL
for (const text of ["https://example.com/watch?v=dQw4w9WgXcQ", "https://youtube.com.evil.test/watch?v=dQw4w9WgXcQ",
    "https://youtube.com@evil.test/watch?v=dQw4w9WgXcQ", "file:///etc/passwd", "ftp://youtube.com/watch?v=dQw4w9WgXcQ",
    "https://youtu.be/short", "https://youtube.com/playlist?list=a%20--exec", "https://youtube.com/@channel", "http://["]) {
    const link = parseLink(text);
    assert.ok(link && !link.video && !link.playlist, text);
}

console.log("links-check OK");
