import path from "path";

/** Where resources/, temp/ and playlists/ live: next to the executable when packaged with pkg, else the source dir. */
export const appDir: string = (process as NodeJS.Process & { pkg?: unknown }).pkg
    ? path.dirname(process.execPath)
    : __dirname;
