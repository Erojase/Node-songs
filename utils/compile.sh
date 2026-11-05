#!/usr/bin/env bash
# Bundles index.ts into dist/main.js, then packages a macOS binary into dist/.
# resources/ must sit next to the binary (copied below).
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

mkdir -p dist
npx esbuild --format=cjs --bundle --platform=node index.ts --outfile=dist/main.js

# pkg is deprecated but still works; ponytail: move to Node SEA if pkg stops supporting new Node versions
npx --yes pkg -t node22-macos-x64,node22-macos-arm64 dist/main.js --out-path dist

rm -rf dist/resources
cp -R resources dist/resources
echo "built into dist/"
