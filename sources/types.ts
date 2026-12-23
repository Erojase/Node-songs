/** One search result from a music source. */
export interface SourceHit {
    source: string;                       // Source.name
    id: string;                           // stable id within the source
    title: string;
    artist?: string;
    durationSec?: number;
    /** Direct audio URL fetchable with a plain HTTP GET + Range (what Fetcher.fetchStream and ffplay need). */
    streamUrl?: string;
    streamHeaders?: Record<string, string>; // required request headers for streamUrl, if any
    /** streamUrl only serves the first ~1MB (offset 0) over plain HTTP: fine for a preview, not for the full file. */
    partial?: boolean;
    /** Page URL a yt-dlp download can use when there is no usable streamUrl. */
    webUrl?: string;
}

/** A result to choose from: metadata only, no stream has been extracted. */
export interface SearchResult {
    id: string;                           // YouTube video id
    title: string;
    artist?: string;
    durationSec?: number;
}

export interface Source {
    readonly name: string;
    /** Best match for a free-text query. `undefined` = no match; throw = the source failed (timeout, blocked, ...). */
    search(query: string): Promise<SourceHit | undefined>;
}
