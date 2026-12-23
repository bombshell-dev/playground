#!/usr/bin/env bash
# Pack the native binaries together so one lockfile works on macOS and Linux.
set -euo pipefail
cd "$(dirname "$0")"
platform=$(node -p 'process.platform + "-" + process.arch')
core="$PWD/../../experiments/ghostwright"
preview="$core/.cache/preview"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
stage="$work/package"
mkdir -p "$stage/dist" "$stage/licenses"
if [[ ${1:-} == --release ]]; then
  for target in linux-x64 darwin-arm64 darwin-x64; do
    install -m755 "dist/ghostty-render-$target" "$stage/dist/"
    cp -R "dist/licenses-$target" "$stage/licenses/$target"
  done
else
  install -m755 "${GHOSTWRIGHT_RENDERER:-dist/ghostty-render-$platform}" "$stage/dist/ghostty-render-$platform"
  bash native/notices.sh "$stage/licenses/$platform"
fi
cp ../../LICENSE README.md "$stage/"
cp native/test-fontconfig.xml "$stage/"
pnpm exec tsc --target esnext --module nodenext --strict --skipLibCheck --types node \
  --declaration --rewriteRelativeImportExtensions --outDir "$stage/dist" src/index.ts src/vitest.ts

# Use the consumer's Ghostwright instance for recorder state and Vitest matchers.
node --input-type=commonjs - "$stage" "${1:-}" <<'JS'
const { name, version, description, license, dependencies } = require('./package.json');
const core = require('../../experiments/ghostwright/package.json');
const release = process.argv[3] === '--release';
require('node:fs').writeFileSync(process.argv[2] + '/package.json', JSON.stringify({
  name, version, description, license, type: 'module',
  os: release ? ['linux', 'darwin'] : [process.platform],
  cpu: release ? ['x64', 'arm64'] : [process.arch],
  exports: { '.': './dist/index.js', './vitest': './dist/vitest.js' },
  dependencies: { pngjs: dependencies.pngjs },
  peerDependencies: { ghostwright: core.version, vitest: core.peerDependencies.vitest },
  peerDependenciesMeta: { vitest: { optional: true } },
}, null, 2));
JS

# Include notices from the pinned source and the packages fetched by Zig.
revision=$(node -p 'require(process.argv[1]).ghostty.commit' "$core/ghostty.lock.json")
git -C "${GHOSTTY_SOURCE:-$core/.cache/ghostty}" archive "$revision" \
  LICENSE vendor/nerd-fonts/LICENSE src/font/res/{README.md,OFL.txt,MIT.txt,BSD-2-Clause.txt} \
  | tar -x -C "$stage/licenses"

node_path=$(node -p 'process.execPath')
export PATH="${node_path%/*}:$PATH"
tools=()
for name in vitest typescript @types/node @types/pngjs; do
  tools+=("$name@$(node -p 'require(process.argv[1] + "/package.json").version' "$name")")
done
cp test/preview.fixture.mts "$work/preview.test.mts"
cp "$preview/ghostwright.tgz" "$work/"
cd "$work"
archive=$(npm pack --silent --ignore-scripts ./package)
echo '{"private":true,"type":"module"}' > package.json
npm install --ignore-scripts --no-audit --no-fund ./ghostwright.tgz "./$archive" "${tools[@]}"
unset GHOSTWRIGHT_RENDERER
if [[ $platform == linux-* ]]; then
  export FONTCONFIG_FILE="$PWD/node_modules/@ghostwright/ghostty/test-fontconfig.xml"
fi
node node_modules/typescript/bin/tsc --module nodenext --target esnext --strict --noEmit preview.test.mts
node node_modules/vitest/vitest.mjs run -u --testTimeout=35000 preview.test.mts
cp "$archive" "$preview/ghostwright-ghostty.tgz"
cp preview.test.mts "$preview/"
printf '%s\n' "${tools[0]}" > "$preview/vitest-version.txt"
