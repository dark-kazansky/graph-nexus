#!/usr/bin/env sh
# Builds the static docs site into docs-site/: only the published folders (no tools/ build scripts).
# Used by Netlify (netlify.toml) and Cloudflare Pages (build command: sh scripts/build-docs-site.sh, output: docs-site).
set -eu
cd "$(dirname "$0")/.."
SRC="API Document"
rm -rf docs-site
mkdir -p docs-site
for item in index.html assets site graph-nexus chrono-graph-nexus; do
  cp -R "$SRC/$item" docs-site/
done
find docs-site -name .DS_Store -delete
echo "docs site built: $(find docs-site -type f | wc -l | tr -d ' ') files in docs-site/"
