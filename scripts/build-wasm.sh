#!/usr/bin/env bash
# Builds the two sim WASM bundles into public/wasm/ (gitignored):
#   public/wasm/st/lc-sim-st.{js,wasm}  single-threaded, SIMD128, stable toolchain
#   public/wasm/mt/lc-sim-mt.{js,wasm}  SIMD128 + rayon threads on shared memory, nightly
# Needs: wasm32-unknown-unknown on stable and nightly, rust-src on nightly, and the
# wasm-bindgen CLI at the exact version pinned in crates/lc-wasm/Cargo.toml.
# Both build with the workspace's [profile.wasm-release] (fat LTO, one codegen unit, no debug info, no fast-math);
# wasm-bindgen drops the name and producers sections.
# Env: LC_WASM_NIGHTLY overrides the nightly toolchain name (default "nightly").
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

NIGHTLY="${LC_WASM_NIGHTLY:-nightly}"
TARGET=wasm32-unknown-unknown
OUT_ST="$ROOT/public/wasm/st"
OUT_MT="$ROOT/public/wasm/mt"
TARGET_DIR_ST="$ROOT/target/wasm-st"
TARGET_DIR_MT="$ROOT/target/wasm-mt"

# The CLI and the crate must agree byte for byte on the bindgen schema.
want="$(sed -n 's/^wasm-bindgen = "=\(.*\)"$/\1/p' crates/lc-wasm/Cargo.toml)"
have="$(wasm-bindgen --version | awk '{print $2}')"
if [[ -z "$want" || "$want" != "$have" ]]; then
  echo "build-wasm: wasm-bindgen CLI is '$have', crates/lc-wasm pins '$want'." >&2
  echo "build-wasm: install it with: cargo install wasm-bindgen-cli --version $want --locked" >&2
  exit 1
fi

echo "==> lc-sim-st (stable, +simd128)"
RUSTFLAGS="-C target-feature=+simd128" \
  cargo +stable build --profile wasm-release -p lc-wasm --target "$TARGET" --no-default-features \
  --target-dir "$TARGET_DIR_ST"
rm -rf "$OUT_ST"
wasm-bindgen --target web --remove-name-section --remove-producers-section --out-dir "$OUT_ST" --out-name lc-sim-st \
  "$TARGET_DIR_ST/$TARGET/wasm-release/lc_wasm.wasm"

echo "==> lc-sim-mt ($NIGHTLY, +simd128,+atomics,+bulk-memory, build-std)"
RUSTFLAGS="-C target-feature=+simd128,+atomics,+bulk-memory \
-C link-arg=--shared-memory -C link-arg=--max-memory=1073741824 -C link-arg=--import-memory \
-C link-arg=--export=__wasm_init_tls -C link-arg=--export=__tls_size \
-C link-arg=--export=__tls_align -C link-arg=--export=__tls_base" \
  cargo "+$NIGHTLY" build --profile wasm-release -p lc-wasm --target "$TARGET" --features wasm-threads \
  -Z build-std=panic_abort,std --target-dir "$TARGET_DIR_MT"
rm -rf "$OUT_MT"
wasm-bindgen --target web --remove-name-section --remove-producers-section --out-dir "$OUT_MT" --out-name lc-sim-mt \
  "$TARGET_DIR_MT/$TARGET/wasm-release/lc_wasm.wasm"

# ES-module glue: tell Node (and any tool reading these folders) so up front.
for d in "$OUT_ST" "$OUT_MT"; do
  printf '{ "type": "module" }\n' > "$d/package.json"
done

for f in "$OUT_ST/lc-sim-st_bg.wasm" "$OUT_MT/lc-sim-mt_bg.wasm"; do
  printf '%10d B  %s\n' "$(wc -c < "$f" | tr -d ' ')" "${f#"$ROOT"/}"
done
