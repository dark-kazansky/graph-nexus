#!/usr/bin/env sh
# Publishes the docs to GitHub Pages: rebuilds docs-site/ and pushes it to the public
# graph-nexus-docs repository (https://dark-kazansky.github.io/graph-nexus-docs/).
# Only the built docs are published; this repository stays private.
set -eu
cd "$(dirname "$0")/.."
DOCS_REPO="https://github.com/dark-kazansky/graph-nexus-docs.git"
sh scripts/build-docs-site.sh
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
git clone -q --depth 1 "$DOCS_REPO" "$WORK"
# Replace everything except the repo's own .git, README and .nojekyll.
find "$WORK" -mindepth 1 -maxdepth 1 ! -name .git ! -name README.md ! -name .nojekyll -exec rm -rf {} +
cp -R docs-site/. "$WORK"/
cd "$WORK"
git add -A
if git diff --cached --quiet; then echo "docs unchanged: nothing to publish"; exit 0; fi
git commit -q -m "docs: update ($(git -C "$OLDPWD" rev-parse --short HEAD))"
git push -q origin main
echo "published: https://dark-kazansky.github.io/graph-nexus-docs/ (Pages redeploys in about a minute)"
