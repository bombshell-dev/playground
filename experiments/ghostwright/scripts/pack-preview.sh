#!/usr/bin/env bash
# Test the exact archive a user downloads, outside the pnpm workspace.
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
archive=$(npm pack --ignore-scripts --silent --pack-destination "$work")
mv "$work/$archive" "$work/ghostwright.tgz"
cp examples/first-test.mjs test/runtime-smoke.mjs test/runner-fixtures/deno{,-pty}.fixture.mts "$work/"
(
  # Resolve workspace runtimes before mise loses the project context in /tmp.
  node_path=$(node -p 'process.execPath')
  if [[ ${1:-} == --deno ]]; then
    deno_path=$(deno eval --no-config 'console.log(Deno.execPath())')
  fi
  export PATH="${node_path%/*}:$PATH"
  cd "$work"
  echo '{"private":true}' > package.json
  npm install --ignore-scripts --no-audit --no-fund --save-dev ./ghostwright.tgz
  node --test first-test.mjs runtime-smoke.mjs
  if [[ ${1:-} == --deno ]]; then
    "$deno_path" test --allow-read --node-modules-dir=manual deno.fixture.mts
    host="$PWD/node_modules/ghostwright/artifacts/pty-host-$(node -p 'process.platform + "-" + process.arch')"
    "$deno_path" test --allow-read --allow-env --allow-run="$host" --node-modules-dir=manual \
      deno-pty.fixture.mts
  fi
)
mkdir -p .cache/preview
cp "$work/ghostwright.tgz" "$work/first-test.mjs" "$work/runtime-smoke.mjs" .cache/preview/
