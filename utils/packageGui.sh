#!/usr/bin/env bash
# Packs the built GUI, its engine and Node into dist/Soundbound-<name>.dmg (macOS) or .tar.gz (Linux).
# Needs: resources/ provisioned, `npm run build:engine`, `cargo build --release` in gui/.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
name=$1
stage=dist/stage
rm -rf "$stage"

if [[ $(uname) == Darwin ]]; then
    root=$stage/Soundbound.app
    bin=$root/Contents/MacOS
    engine=$root/Contents/Resources/engine
else
    root=$stage/soundbound
    bin=$root
    engine=$root/engine
fi
mkdir -p "$bin" "$engine"
cp gui/target/release/soundbound-gui "$bin/soundbound"
cp dist-engine/engine.js "$engine/"
cp -R resources/. "$engine/resources" # the contents: resources may itself be a link
cp "$(node -p process.execPath)" "$engine/node"

if [[ $(uname) == Darwin ]]; then
    licenses=$root/Contents/Resources/licenses
else
    licenses=$root/licenses
fi
mkdir -p "$licenses"
cp installer/SOURCES.txt "$licenses/"

if [[ $(uname) == Darwin ]]; then
    sips -s format png gui/assets/icon.ico --out "$stage/icon.png" >/dev/null
    sips -z 512 512 "$stage/icon.png" >/dev/null
    sips -s format icns "$stage/icon.png" --out "$root/Contents/Resources/icon.icns" >/dev/null
    rm "$stage/icon.png"
    cat > "$root/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
    <key>CFBundleExecutable</key><string>soundbound</string>
    <key>CFBundleIdentifier</key><string>com.github.erojase.soundbound</string>
    <key>CFBundleName</key><string>Soundbound</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleIconFile</key><string>icon</string>
    <key>CFBundleShortVersionString</key><string>${VERSION:-0.0.0}</string>
    <key>LSMinimumSystemVersion</key><string>15.0</string>
    <key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
    codesign --force -s - "$root" # ad hoc: an unsigned bundle is reported as damaged once downloaded
fi

# Verify the staged Linux resources are executable before making the archive.
if [[ $(uname) == Linux ]]; then
    "$engine/resources/mpv" --version >/dev/null
    "$engine/resources/ffmpeg" -version >/dev/null
    "$engine/resources/yt-dlp_linux" --version >/dev/null
fi

# the engine must find everything beside itself
data=$(mktemp -d)
out=$(echo '{"cmd":"playlists"}' | SOUNDBOUND_DATA_DIR="$data" "$engine/node" "$engine/engine.js") || true
grep -q '"playlists"' <<<"$out" || { echo "engine smoke test failed: $out" >&2; exit 1; }
rm -rf "$data"

if [[ $(uname) == Darwin ]]; then
    ln -s /Applications "$stage/Applications" # drag the app onto it to install
    hdiutil create -volname Soundbound -srcfolder "$stage" -ov -format UDZO "dist/Soundbound-$name.dmg"
else
    tar -czf "dist/Soundbound-$name.tar.gz" -C "$stage" "$(basename "$root")"
fi
