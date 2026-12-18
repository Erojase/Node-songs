#!/usr/bin/env bash
# Bundles index.ts into dist/main.js, then packages a macOS binary into dist/.
# resources/ must sit next to the binary (copied below).
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

mkdir -p dist
npx esbuild --format=cjs --bundle --platform=node index.ts --outfile=dist/main.js

# pkg is deprecated and tops out at Node 18 base binaries; ponytail: move to Node SEA when that matters
npx --yes pkg -t node18-macos-x64,node18-macos-arm64 dist/main.js --out-path dist

rm -rf dist/resources
cp -R resources dist/resources
cp node_modules/node-global-key-listener/bin/MacKeyServer dist/resources/
chmod +x dist/resources/MacKeyServer
echo "built into dist/"
