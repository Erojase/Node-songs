import assert from "assert";
import path from "path";

process.env.SOUNDBOUND_DATA_DIR = path.join("C:", "Users", "José Pérez", "Soundbound");
delete process.env.MPV_BIN;

(async () => {
    const { dataDir } = await import("../paths");
    const { mpvBin, mpvArgs, mpvInstalled } = await import("../mpv");

    assert.equal(dataDir, process.env.SOUNDBOUND_DATA_DIR);
    assert.ok(mpvBin("win32").endsWith(path.join("resources", "mpv", "mpv.exe")));
    assert.strictEqual(mpvBin("linux"), "mpv");
    // a bare name is found on PATH, not beside the current directory
    const node = path.basename(process.execPath), searched = process.env.PATH;
    process.env.PATH = path.dirname(process.execPath);
    assert.ok(mpvInstalled(node) && mpvInstalled(process.execPath));
    assert.ok(!mpvInstalled("package.json") && !mpvInstalled(path.join("no", "such", "mpv")));
    process.env.PATH = searched;
    assert.ok(mpvBin("darwin").endsWith(path.join("mpv.app", "Contents", "MacOS", "mpv")));

    const song = path.join(dataDir, "temp", "audio", "a.m4a");
    const win = mpvArgs("pipe", song, { volume: 50 }, "win32");
    assert.ok(!win.some((a) => a.startsWith("--macos-")));
    assert.equal(win[win.length - 1], song);
    assert.ok(mpvArgs("sock", song, { volume: 50 }, "darwin").includes("--macos-app-activation-policy=prohibited"));

    delete process.env.MPV_AUDIO_FALLBACK;
    assert.ok(!mpvArgs("sock", song, { volume: 50 }).includes("--audio-fallback-to-null=yes"));
    process.env.MPV_AUDIO_FALLBACK = "1";
    assert.ok(mpvArgs("sock", song, { volume: 50 }).includes("--audio-fallback-to-null=yes"));

    // every yt-dlp cache write must stay under dataDir (fake binary echoes its arguments)
    const fs = await import("fs");
    const os = await import("os");
    const fake = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sb-paths-")), "yt-dlp.js");
    fs.writeFileSync(fake, 'console.error(process.argv.slice(2).join(" ")); process.exit(1);\n');
    process.env.YTDLP_BIN = fake;
    const { SoundCloudSource } = await import("../sources/soundcloud");
    await assert.rejects(new SoundCloudSource().search("x"), (e: Error) => e.message.includes(`--cache-dir ${path.join(dataDir, "temp", "yt-dlp")}`));
    fs.rmSync(path.dirname(fake), { recursive: true });
})().catch((e) => { console.error(e); process.exit(1); });
