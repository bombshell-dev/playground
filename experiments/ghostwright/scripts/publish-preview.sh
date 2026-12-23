#!/usr/bin/env bash
# Promote only tested archives. Never rebuild them here.
set -euo pipefail
: "${GITHUB_REPOSITORY:?}" "${GITHUB_SHA:?}" "${GITHUB_RUN_ID:?}"
[[ $GITHUB_SHA =~ ^[a-f0-9]{40}$ && $GITHUB_RUN_ID =~ ^[0-9]+$ ]]
export GH_REPO="$GITHUB_REPOSITORY"
pinned="ghostwright-$GITHUB_SHA"
preview=ghostwright-preview
url="https://github.com/$GH_REPO"
cd "${1:?Pass the directory containing the tested archives}"
archives=(ghostwright.tgz ghostwright-ghostty.tgz)
checksums=$(sha256sum "${archives[@]}")
notes=$(cat <<NOTES
[Source]($url/tree/$GITHUB_SHA/experiments/ghostwright) · [Test run]($url/actions/runs/$GITHUB_RUN_ID)

Install this build with Node 24 and run the bundled example.

\`\`\`sh
npm install -D $url/releases/download/$pinned/ghostwright.tgz
node node_modules/ghostwright/examples/first-test.mjs
\`\`\`

The same archive supports stream tests on Windows, macOS and Linux.
PTY hosts are included for Linux and macOS on x64 and ARM64.

For [native screenshots]($url/tree/$GITHUB_SHA/packages/ghostty), install the
optional renderer alongside Ghostwright. It uses Metal on Apple Silicon and
Intel Macs, and Mesa EGL on Linux x64 with glibc.

\`\`\`sh
npm install -D $url/releases/download/$pinned/ghostwright-ghostty.tgz
\`\`\`

SHA-256

\`\`\`text
$checksums
\`\`\`
NOTES
)

create_release() {
  gh release create "$1" "${archives[@]}" --target "$GITHUB_SHA" --prerelease --latest=false \
    --title "Ghostwright preview · $2" --notes "$notes"
}

# A retry may resume after publishing the pinned release. Never replace its bytes.
if gh release view "$pinned" >/dev/null 2>&1; then
  remote=$(gh release view "$pinned" --json assets --jq '.assets[] | [.digest, .name] | join("  ")')
  while read -r digest name; do
    if ! grep -Fxq "sha256:$digest  $name" <<<"$remote"; then
      echo "Refusing to replace pinned $name for $GITHUB_SHA" >&2
      exit 1
    fi
  done <<<"$checksums"
else
  create_release "$pinned" "${GITHUB_SHA:0:12}"
fi

if gh release view "$preview" >/dev/null 2>&1; then
  gh release upload "$preview" "${archives[@]}" --clobber
  gh api --silent --method PATCH "repos/$GH_REPO/git/refs/tags/$preview" -f sha="$GITHUB_SHA" -F force=true
  gh release edit "$preview" --notes "$notes"
else
  create_release "$preview" "latest tested build"
fi
