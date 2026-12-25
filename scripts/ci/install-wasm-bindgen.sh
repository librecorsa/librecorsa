#!/usr/bin/env bash
# Puts the wasm-bindgen CLI on a Linux x86-64 runner's PATH: the project's own release binary, checked against the hash
# below, in place of building it from source in every run. VERSION is the one crates/lc-wasm/Cargo.toml pins (which
# scripts/build-wasm.sh checks); a new version needs its hash here, from the release's .sha256sum file.
set -euo pipefail

VERSION=0.2.130
SHA256=9687f3bb551b9f66f37ed32a40d7913a00f7962db653054e56857bc306c3227f

name="wasm-bindgen-$VERSION-x86_64-unknown-linux-musl"
archive="$RUNNER_TEMP/$name.tar.gz"
dir="$RUNNER_TEMP/wasm-bindgen"

curl -sSfL --retry 3 --retry-all-errors -o "$archive" \
  "https://github.com/wasm-bindgen/wasm-bindgen/releases/download/$VERSION/$name.tar.gz"
echo "$SHA256  $archive" | sha256sum -c -
mkdir -p "$dir"
tar -xzf "$archive" -C "$dir" --strip-components=1 "$name/wasm-bindgen"
"$dir/wasm-bindgen" --version
echo "$dir" >> "$GITHUB_PATH"
