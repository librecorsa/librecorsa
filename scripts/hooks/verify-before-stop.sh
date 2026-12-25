#!/usr/bin/env bash
# Stop hook: before a session ends, runs the checks its uncommitted changes call for, and checks the oracle traces.
#
#  - Rust changed (Cargo.toml present and a dirty *.rs / Cargo.toml / Cargo.lock): cargo test --workspace
#  - TypeScript changed (dirty files under src/, scripts/ or cloudflare/): npm run typecheck
#  - Always, when tests/oracle-fixtures/manifest.sha256.json exists: every file it lists is on disk with its SHA-256
#    and byte size
#
# Exit 0 lets the session stop; exit 2 keeps it going with the failures on stderr (the hook protocol's "block").
# A second stop while the hook is already active (`stop_hook_active`) is let through, so a failure can't loop.
set -u

input="$(cat 2>/dev/null || true)"
case "$input" in
  *'"stop_hook_active":true'* | *'"stop_hook_active": true'*) exit 0 ;;
esac

root="$(git rev-parse --show-toplevel 2>/dev/null)" || exit 0
cd "$root" || exit 0

failures=()
dirty="$(git status --porcelain --untracked-files=all 2>/dev/null | cut -c4- | sed 's/.* -> //')"

if [ -f Cargo.toml ] && printf '%s\n' "$dirty" | grep -Eq '(\.rs|(^|/)Cargo\.(toml|lock))$'; then
  if ! out="$(cargo test --workspace 2>&1)"; then
    failures+=("cargo test --workspace failed:"$'\n'"$(printf '%s\n' "$out" | tail -30)")
  fi
fi

if [ -f package.json ] && printf '%s\n' "$dirty" | grep -Eq '^(src|scripts|cloudflare)/'; then
  if ! out="$(npm run --silent typecheck 2>&1)"; then
    failures+=("npm run typecheck failed:"$'\n'"$(printf '%s\n' "$out" | tail -30)")
  fi
fi

manifest="tests/oracle-fixtures/manifest.sha256.json"
if [ -f "$manifest" ]; then
  if ! out="$(node --input-type=module -e '
    import { readFileSync, existsSync } from "node:fs";
    import { createHash } from "node:crypto";
    const dir = "tests/oracle-fixtures";
    const m = JSON.parse(readFileSync(`${dir}/manifest.sha256.json`, "utf8"));
    const bad = [];
    for (const s of m.scenarios ?? []) {
      const p = `${dir}/${s.file}`;
      if (!existsSync(p)) { bad.push(`${s.file}: missing`); continue; }
      const b = readFileSync(p);
      const h = createHash("sha256").update(b).digest("hex");
      if (h !== s.sha256) bad.push(`${s.file}: sha256 ${h} != manifest ${s.sha256}`);
      if (b.length !== s.bytes) bad.push(`${s.file}: ${b.length} bytes != manifest ${s.bytes}`);
    }
    if (!(m.scenarios ?? []).length) bad.push("manifest lists no scenarios");
    if (bad.length) { console.log(bad.join("\n")); process.exit(1); }
  ' 2>&1)"; then
    failures+=("oracle traces do not match $manifest:"$'\n'"$out")
  fi
fi

if [ "${#failures[@]}" -gt 0 ]; then
  {
    echo "verify-before-stop: fix these before stopping (fix the implementation, never the oracle):"
    for f in "${failures[@]}"; do printf '\n%s\n' "$f"; done
  } >&2
  exit 2
fi
exit 0
