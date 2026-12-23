#!/usr/bin/env bash
# Downloads yt-dlp, ffmpeg and ffplay (macOS) into ./resources, verifying sha256.
# Existing binaries are kept; pass --force to re-download.
set -euo pipefail

# always work from the project root, whatever the caller's cwd
cd "$(dirname "${BASH_SOURCE[0]}")/.."

YTDLP_VERSION="2026.10.26"
# onedir build: the single-file yt-dlp_macos re-extracts itself on every run and macOS re-verifies it each time (~13s per call)
YTDLP_URL="https://github.com/yt-dlp/yt-dlp/releases/download/${YTDLP_VERSION}/yt-dlp_macos.zip"
YTDLP_SHA256="20d98fa608998eff87d1d35a6e9fb65e4b874639a6cc89addc19da3becde3ef1"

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


# fetch_zip <tool> <url> <sha256> [marker]  (marker: path whose existence means "already installed")
fetch_zip() {
    [[ -e ${4:-$1} ]] && return
    fetch "$2" "$3" "$1.zip"
    unzip -oq "$1.zip"
    rm -f "$1.zip"
    chmod +x "$1"
}

rm -f yt-dlp_macos.zip
[[ -d _internal ]] || rm -f yt-dlp_macos # drop a leftover single-file build
fetch_zip yt-dlp_macos "$YTDLP_URL" "$YTDLP_SHA256" _internal

fetch_zip ffmpeg "$FFMPEG_URL" "$FFMPEG_SHA256"
fetch_zip ffplay "$FFPLAY_URL" "$FFPLAY_SHA256"

# OS helpers: built from platform/<os>/ into resources/
if [[ $(uname) == Darwin ]] && command -v swiftc >/dev/null; then
    src=../platform/darwin/nowplaying.swift
    if [[ $src -nt soundbound-nowplaying ]]; then
        for arch in arm64 x86_64; do swiftc -O -target "$arch-apple-macos11" "$src" -o "np-$arch"; done
        lipo -create np-arm64 np-x86_64 -output soundbound-nowplaying
        rm np-arm64 np-x86_64
    fi
else
    echo "swiftc not found: skipping the Now Playing helper"
fi

# first run of a new binary is slow (macOS verification, ~14s); pay it here instead of on the first search
./yt-dlp_macos --version >/dev/null

# ponytail: evermeet ffmpeg builds are x86_64 only (Rosetta on Apple Silicon); swap source if arm64 native is needed
echo "resources ready"
