/** Pasted links are untrusted: only the ids are taken from them and the URL is rebuilt. */
export interface Link { video?: string; playlist?: string }   // canonical YouTube URLs

const LOOKS_LIKE_URL = /^([a-z][a-z0-9+.-]*:\/\/|((www|m|music)\.)?(youtube\.com|youtu\.be)\/)/i;
const HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"]);

/** `undefined`: not a link (a song name). `{}`: a link that names no YouTube video or playlist. */
export function parseLink(text: string): Link | undefined {
    const raw = text.trim();
    if (!LOOKS_LIKE_URL.test(raw)) return undefined;
    let url: URL;
    try {
        url = new URL(raw.includes("://") ? raw : `https://${raw}`);
    } catch {
        return {};
    }
    if (!/^https?:$/.test(url.protocol) || !HOSTS.has(url.hostname)) return {};
    const video = url.hostname === "youtu.be" ? url.pathname.slice(1)
        : url.pathname === "/watch" ? url.searchParams.get("v")
        : /^\/(?:shorts|live|embed)\/([^/]+)/.exec(url.pathname)?.[1];
    const list = url.searchParams.get("list");
    return {
        video: video && /^[\w-]{11}$/.test(video) ? `https://www.youtube.com/watch?v=${video}` : undefined,
        playlist: list && /^[\w-]{2,64}$/.test(list) ? `https://www.youtube.com/playlist?list=${list}` : undefined,
    };
}

/** Text from a remote service, made safe to draw in the terminal. */
export const cleanTitle = (s: string) => s.replace(/[\x00-\x1f\x7f-\x9f]+/g, " ").trim().slice(0, 200);
