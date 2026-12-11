/**
 * Verification checks for F1 2026 grid mockup liveries, 6 retro liveries, and custom colour picker persistence (#139).
 *
 *   npx tsx scripts/verify/verify-liveries.ts
 */
import assert from 'node:assert/strict';
import {
  buildCustomLivery,
  DEFAULT_CUSTOM_LIVERY,
  liveryForDriverCode,
  resolveLivery,
  sanitizeCustomLivery,
} from '../../src/lib/track-data';
import { AI_DRIVERS, AI_RESERVE_DRIVERS } from '../../src/lib/sim/ai-opponents';
import { DEFAULT_PLAYER_SETTINGS, parsePlayerSettings } from '../../src/lib/settings/player-settings';
import { resetAllSettings } from '../../src/components/settings/storage';

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

const HEX_RE = /^#[0-9a-f]{6}$/i;

function hexToRgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbDist(a: string, b: string): number {
  const [ar, ag, ab] = hexToRgb(a);
  const [br, bg, bb] = hexToRgb(b);
  return Math.hypot(ar - br, ag - bg, ab - bb);
}

function relLuminance([r, g, b]: readonly [number, number, number]): number {
  const linear = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrastRatio(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  const la = relLuminance(a);
  const lb = relLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function compositeOver(
  fg: readonly [number, number, number],
  alpha: number,
  bg: readonly [number, number, number],
): [number, number, number] {
  return [
    Math.round(fg[0] * alpha + bg[0] * (1 - alpha)),
    Math.round(fg[1] * alpha + bg[1] * (1 - alpha)),
    Math.round(fg[2] * alpha + bg[2] * (1 - alpha)),
  ];
}

console.log('F1 liveries & custom colour picker');

check('all 11 AI drivers map to 11 distinct colour-aligned 2026 grid liveries with zero collisions', () => {
  const roster = [...AI_DRIVERS, ...AI_RESERVE_DRIVERS];
  const assigned = roster.map((d) => liveryForDriverCode(d.code));
  const ids = new Set(assigned.map((l) => l.id));
  assert.equal(ids.size, roster.length, `expected ${roster.length} distinct AI liveries, got ${ids.size}: ${assigned.map((l) => l.id).join(', ')}`);
  assert.ok(assigned.every((l) => l.category === 'grid2026'), 'all AI liveries should come from grid2026');
  // Every AI driver's HUD timing colour should align tightly with its assigned livery's primary or accent colour
  // AND be strictly closer to its own livery than to any other AI car's livery
  for (let i = 0; i < roster.length; i++) {
    const d = roster[i];
    const liv = assigned[i];
    const ownPrimDist = rgbDist(d.teamColorHex, liv.primary);
    const ownAccDist = rgbDist(d.teamColorHex, liv.accent);
    const ownDist = Math.min(ownPrimDist, ownAccDist);
    assert.ok(
      ownDist < 100,
      `${d.code} (${d.teamColorHex}) does not match ${liv.id} (primary=${liv.primary}, accent=${liv.accent}, dist=${ownDist.toFixed(1)})`,
    );
    for (let j = 0; j < roster.length; j++) {
      if (i === j) continue;
      const other = assigned[j];
      const otherDist = Math.min(rgbDist(d.teamColorHex, other.primary), rgbDist(d.teamColorHex, other.accent));
      assert.ok(
        ownDist < otherDist,
        `${d.code} (${d.teamColorHex}) is closer to ${roster[j].code}'s ${other.id} (dist=${otherDist.toFixed(1)}) than to its own ${liv.id} (dist=${ownDist.toFixed(1)})`,
      );
      if (ownPrimDist <= ownAccDist) {
        const otherPrimDist = rgbDist(d.teamColorHex, other.primary);
        assert.ok(
          ownPrimDist < otherPrimDist,
          `${d.code} (${d.teamColorHex}) body colour is closer to ${roster[j].code}'s ${other.id} primary=${other.primary} (dist=${otherPrimDist.toFixed(1)}) than to its own ${liv.id} primary=${liv.primary} (dist=${ownPrimDist.toFixed(1)})`,
        );
      }
    }
  }
  // Unknown human peer code still resolves deterministically to a grid2026 livery
  const peerA = liveryForDriverCode('XYZ');
  const peerB = liveryForDriverCode('XYZ');
  assert.equal(peerA.id, peerB.id);
  assert.equal(peerA.category, 'grid2026');
});

check('all 11 AI drivers timing colours pass WCAG >= 3:1 on lc-void and HUD glass and stay visually distinct', () => {
  const roster = [...AI_DRIVERS, ...AI_RESERVE_DRIVERS];
  const voidBg = hexToRgb('#08090d'); // --color-lc-void
  const midTrack: [number, number, number] = [128, 128, 128];
  // HUD_GLASS / PHONE_GLASS use bg-lc-void/74; also verify against 72% alpha over mid-grey asphalt
  const hudGlassBg = compositeOver(voidBg, 0.74, midTrack);
  const hudGlass72Bg = compositeOver(voidBg, 0.72, midTrack);
  for (const d of roster) {
    assert.match(d.teamColorHex, HEX_RE, `${d.code} teamColorHex`);
    const rgb = hexToRgb(d.teamColorHex);
    const cVoid = contrastRatio(rgb, voidBg);
    const cGlass = contrastRatio(rgb, hudGlassBg);
    const cGlass72 = contrastRatio(rgb, hudGlass72Bg);
    assert.ok(cVoid >= 3.0, `${d.code} (${d.teamColorHex}) contrast on #08090d is ${cVoid.toFixed(2)}:1 (< 3.0:1)`);
    assert.ok(cGlass >= 3.0, `${d.code} (${d.teamColorHex}) contrast on HUD_GLASS (bg-lc-void/74 over mid-grey) is ${cGlass.toFixed(2)}:1 (< 3.0:1)`);
    assert.ok(cGlass72 >= 3.0, `${d.code} (${d.teamColorHex}) contrast on rgba(8,9,13,0.72) over mid-grey is ${cGlass72.toFixed(2)}:1 (< 3.0:1)`);
  }
  for (let i = 0; i < roster.length; i++) {
    for (let j = i + 1; j < roster.length; j++) {
      const dist = rgbDist(roster[i].teamColorHex, roster[j].teamColorHex);
      assert.ok(
        dist >= 60,
        `${roster[i].code} (${roster[i].teamColorHex}) and ${roster[j].code} (${roster[j].teamColorHex}) are too similar (RGB dist=${dist.toFixed(1)} < 60)`,
      );
    }
  }
});

check('custom colour picker builds, resolves, sanitizes and persists cleanly', () => {
  const custom = { primary: '#12AB34', secondary: '#0A0B0C', accent: '#FF8800' };
  const built = buildCustomLivery(custom);
  assert.equal(built.id, 'custom');
  assert.equal(built.primary, '#12ab34');
  assert.equal(built.secondary, '#0a0b0c');
  assert.equal(built.accent, '#ff8800');

  const resolved = resolveLivery('custom', custom);
  assert.deepEqual(
    { id: resolved.id, primary: resolved.primary, secondary: resolved.secondary, accent: resolved.accent },
    { id: 'custom', primary: '#12ab34', secondary: '#0a0b0c', accent: '#ff8800' },
  );
  assert.equal(resolveLivery('nonexistent_livery', custom).id, 'librecorsa');

  const sanitized = sanitizeCustomLivery({ primary: 'red', secondary: '#112233', accent: 42 });
  assert.equal(sanitized.primary, DEFAULT_CUSTOM_LIVERY.primary);
  assert.equal(sanitized.secondary, '#112233');
  assert.equal(sanitized.accent, DEFAULT_CUSTOM_LIVERY.accent);

  const saved = parsePlayerSettings({ liveryId: 'custom', customLivery: custom });
  assert.equal(saved.liveryId, 'custom');
  assert.deepEqual(saved.customLivery, { primary: '#12ab34', secondary: '#0a0b0c', accent: '#ff8800' });

  const afterReset = resetAllSettings({ ...DEFAULT_PLAYER_SETTINGS, liveryId: 'custom', customLivery: saved.customLivery });
  assert.equal(afterReset.liveryId, 'custom');
  assert.deepEqual(afterReset.customLivery, saved.customLivery);

  // Legacy IDs alias cleanly so previously saved player settings keep working
  assert.equal(resolveLivery('oracle_red_bull', custom).id, 'grid26_cobalt');
  assert.equal(resolveLivery('retro_tri_92', custom).id, 'retro_tri_93');
  assert.equal(resolveLivery('retro_emerald_91', custom).id, 'retro_fluoro_09');
  assert.equal(resolveLivery('retro_powder_69', custom).id, 'retro_hornet_99');
});

console.log(`\n${passed} checks passed`);
