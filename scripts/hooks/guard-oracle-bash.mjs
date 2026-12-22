#!/usr/bin/env node
/**
 * PreToolUse hook for Bash: blocks a command that would change the read-only oracle (CLAUDE.md §3): the golden traces
 * in tests/oracle-fixtures/, the suites in scripts/verify/, and scripts/lib/gt3-reference.ts. Reading them, running
 * them and staging them is allowed; removing, moving, overwriting, editing in place, chmod/chown and redirecting into
 * them is not.
 *
 *   echo '{"tool_name":"Bash","tool_input":{"command":"rm tests/oracle-fixtures/x"}}' | node scripts/hooks/guard-oracle-bash.mjs
 *   node scripts/hooks/guard-oracle-bash.mjs --self-test
 *
 * Exit 0 lets the command run; exit 2 blocks it with the reason on stderr (the hook protocol's "block").
 */

import path from 'node:path';

/** The oracle, relative to the repository root */
const ORACLE = ['tests/oracle-fixtures', 'scripts/verify', 'scripts/lib/gt3-reference.ts'];
/** A protected path named in any form, absolute paths of other checkouts included */
const PROTECTED = [/(^|[\s/'"=:])tests\/oracle-fixtures(\/|\b|$)/, /(^|[\s/'"=:])scripts\/verify(\/|\b|$)/, /(^|[\s/'"=:])scripts\/lib\/gt3-reference\.ts\b/];
/** Directories that hold the oracle: removing, moving or re-permissioning one of them takes the oracle with it */
const ANCESTORS = new Set(['.', 'tests', 'scripts', 'scripts/lib']);
const ROOT = path.resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd());

const touchesProtected = (s) => PROTECTED.some((re) => re.test(s));

/** A word as a path relative to the repository root, given the directory the command has cd'd to (null: outside) */
function relPath(word, cwdRel) {
  const abs = path.resolve(ROOT, cwdRel, word);
  if (abs === ROOT) return '.';
  return abs.startsWith(ROOT + path.sep) ? path.relative(ROOT, abs).split(path.sep).join('/') : null;
}

const globRe = (g) => new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]') + '$');

/** The word names the oracle, a file in it, or (with `ancestors`) a directory that holds it */
function hits(word, cwdRel, ancestors) {
  if (touchesProtected(' ' + word)) return true;
  const rel = relPath(word, cwdRel);
  if (rel === null) return false;
  const inOracle = (r) => ORACLE.some((o) => r === o || r.startsWith(o + '/'));
  if (/[*?]/.test(rel)) {
    const re = globRe(rel);
    return ORACLE.some((o) => re.test(o)) || (ancestors && [...ANCESTORS].some((d) => re.test(d))) || inOracle(rel.replace(/\/[^/]*[*?][^/]*$/, '/x'));
  }
  return inOracle(rel) || (ancestors && ANCESTORS.has(rel));
}

/** Commands that change, remove or re-permission any path they are given */
const MUTATORS = new Set(['rm', 'rmdir', 'unlink', 'shred', 'mv', 'chmod', 'chown', 'chgrp', 'chflags', 'touch', 'truncate', 'tee', 'ln', 'install', 'patch', 'xattr', 'setfacl']);
/** Commands that only write to their last argument */
const COPIERS = new Set(['cp', 'rsync', 'ditto', 'scp']);
/** Commands that edit in place with -i / --in-place */
const IN_PLACE = new Set(['sed', 'gsed', 'perl', 'ruby']);
const GIT_MUTATORS = new Set(['rm', 'mv', 'checkout', 'restore', 'clean', 'apply', 'am', 'stash', 'reset', 'switch']);
/** Interpreter one-liners that write files */
const SCRIPT_WRITE = /\b(writeFile(Sync)?|appendFile(Sync)?|unlink(Sync)?|rm(Sync)?|rmdir(Sync)?|rename(Sync)?|chmod(Sync)?|copyFile(Sync)?|createWriteStream|truncate(Sync)?|os\.remove|os\.unlink|shutil\.|open\([^)]*['"][wa+])/;
const INTERPRETERS = new Set(['node', 'python', 'python3', 'deno', 'bun', 'ruby', 'perl']);

/** Splits a command line into simple commands at ; && || | & and newlines, outside quotes */
function splitCommands(cmd) {
  const out = [];
  let cur = '';
  let q = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (q) {
      cur += ch;
      if (ch === q && cmd[i - 1] !== '\\') q = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      q = ch;
      cur += ch;
      continue;
    }
    // `2>&1`, `&>`: an ampersand inside a redirection is not a separator
    if (ch === '&' && (cmd[i - 1] === '>' || cmd[i + 1] === '>')) {
      cur += ch;
      continue;
    }
    if (ch === ';' || ch === '\n' || ch === '|' || ch === '&') {
      out.push(cur);
      cur = '';
      if ((ch === '|' || ch === '&') && cmd[i + 1] === ch) i++;
      continue;
    }
    // $( … ) and backticks: their contents are commands too
    if (ch === '(' || ch === ')' || ch === '`') {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

/** Shell words of a simple command, quotes removed */
function words(seg) {
  const out = [];
  const re = /"((?:\\.|[^"\\])*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(seg))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

/** Redirection targets of a simple command (`>`, `>>`, `&>`, `n>`), skipping fd duplications like 2>&1 */
function redirectTargets(seg) {
  const out = [];
  const re = /(?:^|[^<>&\d])(?:\d|&)?>>?\|?\s*(?!&)("[^"]*"|'[^']*'|[^\s;&|<>]+)/g;
  let m;
  while ((m = re.exec(seg))) out.push(m[1].replace(/^["']|["']$/g, ''));
  return out;
}

/** Why a command must not run, or null */
export function blockReason(cmd) {
  if (typeof cmd !== 'string' || !cmd.trim()) return null;
  let cwdRel = '.';
  for (const seg of splitCommands(cmd)) {
    for (const t of redirectTargets(seg)) {
      if (t === '/dev/null' || t.startsWith('/dev/fd/')) continue;
      if (hits(t, cwdRel, false)) return `redirects output into the oracle (${t})`;
    }
    let w = words(seg);
    // Leading env assignments and wrappers
    while (w.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0]) || ['sudo', 'command', 'builtin', 'exec', 'env', 'nohup', 'time', 'xargs'].includes(w[0]))) w = w.slice(1);
    if (!w.length) continue;
    const prog = w[0].split('/').pop();
    const args = w.slice(1);
    const nonFlag = args.filter((a) => !a.startsWith('-'));
    const anyHit = (list, ancestors = false) => list.some((a) => hits(a, cwdRel, ancestors));

    if (prog === 'cd' || prog === 'pushd') {
      const rel = relPath(args[0] ?? '.', cwdRel);
      // Outside the repository: paths are judged by name alone from there
      cwdRel = rel ?? '/outside';
      continue;
    }
    if (MUTATORS.has(prog) && anyHit(nonFlag, true)) return `${prog} on the read-only oracle`;
    if (COPIERS.has(prog) && nonFlag.length && anyHit([nonFlag[nonFlag.length - 1]])) return `${prog} into the read-only oracle`;
    if (IN_PLACE.has(prog) && args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place')) && anyHit(nonFlag)) return `${prog} -i on the read-only oracle`;
    if (prog === 'dd' && args.some((a) => a.startsWith('of=') && anyHit([a.slice(3)]))) return 'dd into the read-only oracle';
    if (prog === 'git') {
      const sub = args.find((a) => !a.startsWith('-'));
      const rest = sub ? args.slice(args.indexOf(sub) + 1).filter((a) => !a.startsWith('-')) : [];
      if (sub && GIT_MUTATORS.has(sub) && anyHit(rest, sub === 'rm' || sub === 'mv')) return `git ${sub} on the read-only oracle`;
    }
    if (prog === 'find' && (args.includes('-delete') || args.some((a) => a === '-exec' || a === '-execdir'))) {
      const exec = args.slice(args.findIndex((a) => a === '-exec' || a === '-execdir') + 1);
      const mutating = args.includes('-delete') || (exec[0] && (MUTATORS.has(exec[0]) || IN_PLACE.has(exec[0])));
      const roots = args.slice(0, Math.max(1, args.findIndex((a) => a.startsWith('-')))).filter((a) => !a.startsWith('-'));
      if (mutating && anyHit(roots.length ? roots : ['.'], true)) return 'find -delete / -exec mutation over the read-only oracle';
    }
    if (INTERPRETERS.has(prog) && args.some((a) => a === '-e' || a === '-c' || a === '--eval' || a === '-p') && SCRIPT_WRITE.test(seg) && touchesProtected(seg)) return `${prog} one-liner writing to the read-only oracle`;
    if ((prog === 'npx' || prog === 'prettier' || prog === 'eslint') && args.some((a) => a === '--write' || a === '--fix') && anyHit(nonFlag)) return 'formatter rewriting the read-only oracle';
  }
  return null;
}

const SELF_TEST = {
  block: [
    'rm tests/oracle-fixtures/gt3_valencia_motec.lcv3',
    'rm -rf tests/oracle-fixtures',
    'rm -f "tests/oracle-fixtures/manifest.sha256.json"',
    'chmod 644 tests/oracle-fixtures/*',
    'chmod +w scripts/lib/gt3-reference.ts',
    'echo x > tests/oracle-fixtures/manifest.sha256.json',
    'cat a.json >> scripts/verify/verify-gt3.ts',
    'npm run x 2>&1 > scripts/verify/out.txt',
    "sed -i '' 's/0.05/0.5/' scripts/verify/verify-gt3-telemetry.ts",
    "perl -pi -e 's/a/b/' scripts/lib/gt3-reference.ts",
    'mv scripts/verify/verify-gt3.ts /tmp/x.ts',
    'cp /tmp/new.lcv3 tests/oracle-fixtures/wet_aquaplaning.lcv3',
    'git rm scripts/verify/verify-race-contact.ts',
    'git checkout -- tests/oracle-fixtures/ai_race_contact.lcv3',
    'find tests/oracle-fixtures -name "*.lcv3" -delete',
    'find scripts/verify -name "*.ts" -exec rm {} \\;',
    'cd tests/oracle-fixtures && rm manifest.sha256.json',
    'cd scripts/verify; echo hi > run-verify.mjs',
    'truncate -s 0 tests/oracle-fixtures/ai_race_contact.lcv3',
    'echo x | tee scripts/lib/gt3-reference.ts',
    'dd if=/dev/zero of=tests/oracle-fixtures/gt3_valencia_motec.lcv3 bs=1 count=1',
    'node -e "require(\'fs\').writeFileSync(\'tests/oracle-fixtures/manifest.sha256.json\', \'{}\')"',
    'true && touch scripts/verify/new.ts',
    'npx prettier --write scripts/verify/verify-gt3.ts',
    'sudo rm tests/oracle-fixtures/x.lcv3',
    'rm -rf tests',
    'rm -rf scripts/',
    'mv scripts /tmp/old-scripts',
    'chmod -R u+w .',
    'chmod -R 755 tests/*',
    'cd tests && rm -rf oracle-fixtures',
    'cd scripts/lib && sed -i "" s/a/b/ gt3-reference.ts',
    'git rm -r scripts',
    'find . -name "*.lcv3" -delete',
    'rm -rf ./scripts/verify/../verify',
  ],
  allow: [
    'node scripts/verify/run-verify.mjs gt3-telemetry',
    'npx tsx scripts/verify/verify-race-contact.ts',
    'npx tsx scripts/oracle/export-v3-traces.ts --verify',
    'npm run typecheck',
    'cat tests/oracle-fixtures/manifest.sha256.json',
    'shasum -a 256 tests/oracle-fixtures/*.lcv3',
    'ls -la tests/oracle-fixtures',
    'node scripts/verify/run-verify.mjs gt3-telemetry 2>&1 | tail -20',
    'node scripts/verify/run-verify.mjs gt3-telemetry > /dev/null 2>&1',
    'cat tests/oracle-fixtures/manifest.sha256.json > /tmp/manifest-copy.json',
    'cp tests/oracle-fixtures/ai_race_contact.lcv3 /tmp/copy.lcv3',
    'grep -n FIXED_DT scripts/lib/gt3-reference.ts',
    'git add tests/oracle-fixtures/manifest.sha256.json',
    'git diff scripts/verify',
    'git log --oneline -- scripts/verify',
    'rm -rf /tmp/scratch && mkdir /tmp/scratch',
    'sed -n 1,20p scripts/verify/verify-gt3.ts',
    'echo "done" > /tmp/out.txt',
    'cd src && rm -f old.ts',
    'find tests/oracle-fixtures -name "*.lcv3"',
    'chmod +x scripts/hooks/verify-before-stop.sh',
    'rm -rf scripts/oracle/tmp tests/other-fixtures',
    'cd /tmp && rm -rf tests',
    'find src -name "*.orig" -delete',
    'git checkout -- src/lib/sim/foo.ts',
    'node -e "console.log(require(\'fs\').readFileSync(\'tests/oracle-fixtures/manifest.sha256.json\',\'utf8\'))"',
  ],
};

function selfTest() {
  let bad = 0;
  for (const c of SELF_TEST.block) {
    const r = blockReason(c);
    if (!r) bad++;
    console.log(`${r ? 'PASS' : 'FAIL'}  blocks  ${c}${r ? `  (${r})` : ''}`);
  }
  for (const c of SELF_TEST.allow) {
    const r = blockReason(c);
    if (r) bad++;
    console.log(`${r ? 'FAIL' : 'PASS'}  allows  ${c}${r ? `  (${r})` : ''}`);
  }
  console.log(bad ? `\n${bad} self-test case(s) failed.` : `\nAll ${SELF_TEST.block.length + SELF_TEST.allow.length} self-test cases passed.`);
  process.exit(bad ? 1 : 0);
}

async function main() {
  if (process.argv.includes('--self-test')) return selfTest();
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  let input;
  try {
    input = JSON.parse(raw || '{}');
  } catch {
    process.exit(0);
  }
  if (input.tool_name && input.tool_name !== 'Bash') process.exit(0);
  const reason = blockReason(input.tool_input?.command);
  if (reason) {
    process.stderr.write(
      `Blocked: ${reason}. tests/oracle-fixtures/, scripts/verify/ and scripts/lib/gt3-reference.ts are the read-only oracle (CLAUDE.md §3): fix the implementation, never the oracle.\n`
    );
    process.exit(2);
  }
  process.exit(0);
}

main();
