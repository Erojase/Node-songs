import path from "path";

/** Where resources/ lives: next to the executable when packaged with pkg, else the source dir. */
export const appDir: string = (process as NodeJS.Process & { pkg?: unknown }).pkg
    ? path.dirname(process.execPath)
    : __dirname;

/** Where everything the app writes lives; the install folder may be read-only. */
export const dataDir: string = process.env.SOUNDBOUND_DATA_DIR || appDir;
