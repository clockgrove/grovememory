#!/usr/bin/env bash
# Compare clean global installations on Linux, even when npm's usual cache is warm.
set -eu
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
archive=$(npm pack --silent --pack-destination "$root")
for run in 1 2 3; do
  prefix="$root/$run"
  time ONNXRUNTIME_NODE_INSTALL=skip npm install -g --prefix "$prefix" --cache "$root/cache-$run" --no-audit --no-fund "$root/$archive"
  folder="$prefix/lib/node_modules/@clockgrove/grovememory"
  du -sb "$folder"
  du -sb "$folder"/node_modules/* | sort -rn | head -10
done
