#!/usr/bin/env bash
# Collect dependency notices on each build host, including platform-specific Zig packages.
set -euo pipefail
dest=${1:?Pass an absolute output directory}
mkdir -p "$dest"
cd "${ZIG_LOCAL_PKG_DIR:-.cache/zig-pkg}"
find . -maxdepth 3 -type f \( -iname 'license' -o -iname 'license.*' -o -name 'LICENSE-*' \
  -o -iname copying -o -iname copyright -o -name OFL.txt -o -name FTL.TXT \) -print0 |
  tar -cf - --null -T - | tar -xf - -C "$dest"
