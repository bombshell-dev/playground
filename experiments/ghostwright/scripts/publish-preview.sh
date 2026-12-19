#!/usr/bin/env bash
# Promote the exact archive tested on Linux, macOS and Windows. Never rebuild it here.
set -euo pipefail
: "${GITHUB_REPOSITORY:?}" "${GITHUB_SHA:?}" "${GITHUB_RUN_ID:?}"
[[ $GITHUB_SHA =~ ^[a-f0-9]{40}$ && $GITHUB_RUN_ID =~ ^[0-9]+$ ]]
export GH_REPO="$GITHUB_REPOSITORY"
pinned="ghostwright-$GITHUB_SHA"
preview=ghostwright-preview
url="https://github.com/$GH_REPO"
archive="${1:?Pass the directory containing ghostwright.tgz}/ghostwright.tgz"
digest=$(sha256sum "$archive" | cut -d ' ' -f1)
notes=$(cat <<EOF
[Source]($url/tree/$GITHUB_SHA/experiments/ghostwright) · [Test run]($url/actions/runs/$GITHUB_RUN_ID)

Install this build with Node 24 and run the bundled example.

\`\`\`sh
npm install -D $url/releases/download/$pinned/ghostwright.tgz
node node_modules/ghostwright/examples/first-test.mjs
\`\`\`

The same archive supports stream tests on Windows, macOS and Linux.
PTY hosts are included for Linux x64 and both Intel and Apple Silicon Macs.

SHA-256: \`$digest\`
EOF
)

create_release() {
  gh release create "$1" "$archive" --target "$GITHUB_SHA" --prerelease --latest=false \
    --title "Ghostwright preview · $2" --notes "$notes"
}

# A retry may resume after publishing the pinned release. Never replace its bytes.
if gh release view "$pinned" >/dev/null 2>&1; then
  remote=$(gh release view "$pinned" --json assets --jq '.assets[] | select(.name == "ghostwright.tgz") | .digest')
  if [[ $remote != "sha256:$digest" ]]; then
    echo "Refusing to replace the pinned archive for $GITHUB_SHA" >&2
    exit 1
  fi
else
  create_release "$pinned" "${GITHUB_SHA:0:12}"
fi

if gh release view "$preview" >/dev/null 2>&1; then
  gh release upload "$preview" "$archive" --clobber
  gh api --silent --method PATCH "repos/$GH_REPO/git/refs/tags/$preview" -f sha="$GITHUB_SHA" -F force=true
  gh release edit "$preview" --notes "$notes"
else
  create_release "$preview" "latest tested build"
fi
