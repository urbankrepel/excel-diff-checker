#!/usr/bin/env bash
# Copies the site to _site/ and appends a content hash to every script/style reference
# (e.g. app.js?v=3fa9c01b2e). A file's hash changes only when its content changes,
# so browsers always fetch new code after a deploy and keep caching unchanged files.
set -euo pipefail
cd "$(dirname "$0")"
rm -rf _site && mkdir _site
cp -r index.html app.js worker.js style.css vendor _site/
[ -f CNAME ] && cp CNAME _site/ || true
h() { sha256sum "$1" | cut -c1-10; }

# innermost first: library -> worker -> app -> page
xv=$(h _site/vendor/xlsx.full.min.js)
sed -i -E "s#(vendor/xlsx\.full\.min\.js)(\?v=[A-Za-z0-9]+)?#\1?v=$xv#" _site/worker.js
wv=$(h _site/worker.js)
sed -i -E "s#(worker\.js)(\?v=[A-Za-z0-9]+)?#\1?v=$wv#" _site/app.js
av=$(h _site/app.js); sv=$(h _site/style.css)
sed -i -E "s#(app\.js)(\?v=[A-Za-z0-9]+)?#\1?v=$av#; s#(style\.css)(\?v=[A-Za-z0-9]+)?#\1?v=$sv#" _site/index.html
echo "built _site  style=$sv app=$av worker=$wv xlsx=$xv"
