#!/usr/bin/env bash
# Build from a disposable export of the exact Ghostty pinned by Ghostwright.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
ghostwright=$(cd "$here/../../../experiments/ghostwright" && pwd)
source_dir=${GHOSTTY_SOURCE:-"$ghostwright/.cache/ghostty"}
read -r revision version zig_version < <(node -p 'const lock = require(process.argv[1]); [lock.ghostty.commit, lock.ghostty.version, lock.zigVersion].join(" ")' "$ghostwright/ghostty.lock.json")
platform=$(node -p 'process.platform + "-" + process.arch')
dest=${GHOSTWRIGHT_RENDERER:-"$here/../dist/ghostty-render-$platform"}
[[ $dest == /* ]] || dest="$PWD/$dest"
mkdir -p "$(dirname "$dest")"
work=$(mktemp -d "${TMPDIR:-/tmp}/ghostty-probe.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
echo "Building Ghostty $revision" >&2
[[ $(zig version) == "$zig_version" ]] || { echo "Use Zig $zig_version" >&2; exit 1; }
git -C "$source_dir" archive "$revision" | tar -x -C "$work"
cd "$work"
cp "$here/"{build.zig,main.c} .
cp "$here/"{offscreen,pointer,metal_capture,mesa_capture}.zig src/
if [[ $(uname -s) == Darwin ]]; then
  cp "$here/surface.m" .
  if ! xcrun -sdk macosx metal --version >/dev/null 2>&1 || ! xcrun --find metallib >/dev/null 2>&1; then
    echo "Using runtime Metal shader compilation in the disposable export" >&2
    git apply "$here/runtime-shaders.patch"
  fi
  backend=(-Demit-macos-app=false -Drenderer=metal)
else
  backend=(-Dapp-runtime=none -Drenderer=opengl)
fi
zig build -j2 --pkg-dir "${ZIG_LOCAL_PKG_DIR:-$here/../.cache/zig-pkg}" \
  --cache-dir "${ZIG_LOCAL_CACHE_DIR:-$here/../.cache/zig-cache}" \
  -Dsimd=false -Dsentry=false -Di18n=false -Doptimize=ReleaseSmall \
  -Dlib-version-string="$version" "${backend[@]}" "$@"
install -m 755 zig-out/bin/offscreen "$dest"
echo "$dest"
