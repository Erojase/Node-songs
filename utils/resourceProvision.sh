#!/usr/bin/env bash
# Downloads yt-dlp, ffmpeg and mpv (macOS) into ./resources, verifying sha256.
# On Linux only yt-dlp: ffmpeg and mpv come from the system packages.
# Existing binaries are kept; pass --force to re-download.
set -euo pipefail

# always work from the project root, whatever the caller's cwd
cd "$(dirname "${BASH_SOURCE[0]}")/.."

YTDLP_VERSION="2026.12.12"
# onedir build: the single-file yt-dlp_macos re-extracts itself on every run and macOS re-verifies it each time (~13s per call)
YTDLP_URL="https://github.com/yt-dlp/yt-dlp/releases/download/${YTDLP_VERSION}/yt-dlp_macos.zip"
YTDLP_SHA256="29148ce37b511c90c7df1972b0c42746b20eef22dfc307224a1364ca3b5e1991"

FFMPEG_URL="https://evermeet.cx/ffmpeg/ffmpeg-9.0.2.zip"
FFMPEG_SHA256="4acc0be580f9b2788029eb7bd4d645ff87968911b0a62aeeb3940d42d54558d5"

MPV_VERSION="0.42.0"
if [[ $(uname -m) == arm64 ]]; then
    MPV_ASSET="mpv-v${MPV_VERSION}-macos-15-arm.zip"
    MPV_SHA256="be1b8d2445e6880860869c080b8710dee189721f1fa4689840db6a2c10d7be69"
else
    MPV_ASSET="mpv-v${MPV_VERSION}-macos-15-intel.zip"
    MPV_SHA256="2d2f34350ff844b6014c35f21ca142937275e19c0c673150a8564fcd2f3bfa14"
fi
MPV_URL="https://github.com/mpv-player/mpv/releases/download/v${MPV_VERSION}/${MPV_ASSET}"

[[ "${1:-}" == "--force" ]] && rm -rf resources

if [[ $(uname) == Linux ]]; then
    mkdir -p resources && cd resources
    if [[ ! -e _internal ]]; then
        curl -fsSL "https://github.com/yt-dlp/yt-dlp/releases/download/${YTDLP_VERSION}/yt-dlp_linux.zip" -o yt-dlp.zip
        echo "37490532c844b62736f0625b355ef7af7f9006ffc7a7fcb51a4a0edd07294367  yt-dlp.zip" | sha256sum -c - >/dev/null
        unzip -oq yt-dlp.zip && rm yt-dlp.zip
    fi
    chmod +x yt-dlp_linux
    ./yt-dlp_linux --version >/dev/null
    echo "resources ready (install mpv and ffmpeg with your package manager)"
    exit
fi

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
# the pin changed: drop the old build so it is downloaded again
if [[ -x yt-dlp_macos && $(./yt-dlp_macos --version) != "$YTDLP_VERSION" ]]; then rm -rf yt-dlp_macos _internal; fi
fetch_zip yt-dlp_macos "$YTDLP_URL" "$YTDLP_SHA256" _internal

fetch_zip ffmpeg "$FFMPEG_URL" "$FFMPEG_SHA256"
rm -f ffplay # replaced by mpv

# the release zip holds mpv.tar.gz, which holds mpv.app; unpack aside so a failed run leaves no half mpv.app
if [[ ! -e mpv.app ]]; then
    fetch "$MPV_URL" "$MPV_SHA256" mpv.zip
    rm -rf mpv.tmp
    mkdir mpv.tmp
    unzip -oq mpv.zip -d mpv.tmp
    tar -xzf mpv.tmp/mpv.tar.gz -C mpv.tmp
    mv mpv.tmp/mpv.app .
    rm -rf mpv.tmp mpv.zip
fi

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
./mpv.app/Contents/MacOS/mpv --version >/dev/null

# ponytail: evermeet ffmpeg builds are x86_64 only (Rosetta on Apple Silicon); swap source if arm64 native is needed
echo "resources ready"
