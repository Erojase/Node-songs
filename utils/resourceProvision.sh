#!/usr/bin/env bash
# Downloads yt-dlp, ffmpeg and ffplay (macOS) into ./resources, verifying sha256.
# Existing binaries are kept; pass --force to re-download.
set -euo pipefail

# always work from the project root, whatever the caller's cwd
cd "$(dirname "${BASH_SOURCE[0]}")/.."

YTDLP_VERSION="2026.10.26"
YTDLP_URL="https://github.com/yt-dlp/yt-dlp/releases/download/${YTDLP_VERSION}/yt-dlp_macos"
YTDLP_SHA256="0f922c15ccc0b83eefa1c8bc9104e434318c4bf16e408e1ee93b7745a6efe0aa"

FFMPEG_URL="https://evermeet.cx/ffmpeg/ffmpeg-9.0.2.zip"
FFMPEG_SHA256="4acc0be580f9b2788029eb7bd4d645ff87968911b0a62aeeb3940d42d54558d5"

FFPLAY_URL="https://evermeet.cx/ffmpeg/ffplay-9.0.2.zip"
FFPLAY_SHA256="4077ee5f0361bdfb994ff0205c95aded5301db6f8b02d2068a2fb6505793dc93"

[[ "${1:-}" == "--force" ]] && rm -rf resources

mkdir -p resources
cd resources

# fetch <url> <sha256> <outfile>
fetch() {
    curl -fsSL "$1" -o "$3"
    echo "$2  $3" | shasum -a 256 -c - >/dev/null || { echo "checksum mismatch: $3" >&2; rm -f "$3"; exit 1; }
}

[[ -x yt-dlp_macos ]] || { fetch "$YTDLP_URL" "$YTDLP_SHA256" yt-dlp_macos; chmod +x yt-dlp_macos; }

# fetch_zip <tool> <url> <sha256>
fetch_zip() {
    [[ -x $1 ]] && return
    fetch "$2" "$3" "$1.zip"
    unzip -oq "$1.zip" "$1"
    rm -f "$1.zip"
    chmod +x "$1"
}

fetch_zip ffmpeg "$FFMPEG_URL" "$FFMPEG_SHA256"
fetch_zip ffplay "$FFPLAY_URL" "$FFPLAY_SHA256"

# ponytail: evermeet ffmpeg builds are x86_64 only (Rosetta on Apple Silicon); swap source if arm64 native is needed
echo "resources ready"
