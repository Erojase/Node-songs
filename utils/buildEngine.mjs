// Bundles the GUI engine into dist-engine/engine.js. It looks for resources/ beside that file.
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

await build({
    absWorkingDir: fileURLToPath(new URL("..", import.meta.url)),
    entryPoints: ["engine.ts"],
    outfile: "dist-engine/engine.js",
    bundle: true,
    platform: "node",
    format: "cjs",
    logLevel: "info",
});
