#!/usr/bin/env bash
# Test the exact archive a user downloads, outside the pnpm workspace.
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
archive=$(npm pack --ignore-scripts --silent --pack-destination "$work")
mv "$work/$archive" "$work/ghostwright.tgz"
cp examples/first-test.mjs test/runtime-smoke.mjs "$work/"
(
  # Keep the workspace's Node version when mise loses the project context in /tmp.
  node_path=$(node -p 'process.execPath')
  export PATH="${node_path%/*}:$PATH"
  cd "$work"
  echo '{"private":true}' > package.json
  npm install --ignore-scripts --no-audit --no-fund --save-dev ./ghostwright.tgz
  node --test first-test.mjs runtime-smoke.mjs
)
mkdir -p .cache/preview
cp "$work/ghostwright.tgz" "$work/first-test.mjs" "$work/runtime-smoke.mjs" .cache/preview/
