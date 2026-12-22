/**
 * Headless checks of where the in-race HUD's glass keeps its backdrop blur and where it drops it (`HUD_GLASS`,
 * `HUD_GLASS_FLAT` in hud-format.ts). The road behind a HUD plate is a 60 fps canvas, so a blurred plate makes the
 * compositor re-sample and re-blur that region every frame even when nothing on the plate has moved. The blur comes
 * off wherever the player drives by touch and stays everywhere else:
 *
 *  - it goes on a coarse pointer (`pointer-coarse`: a phone or a tablet, the same test the touch controls use for a
 *    touch screen) and while the touch driving controls are up (`data-touch-drive` on <html>, set by TouchControls);
 *  - it stays for desktop driving with a mouse, a pad or a wheel, and in the menus, the pause menu, the race results
 *    and the modals, which never use the HUD's glass;
 *  - the Phone HUD keeps its own thinner 74 % plate (#333) rather than the 88 % the blur-less plate takes.
 *
 * The compiled rules are checked against Tailwind itself, not just read as strings, because the 88 % plate and the
 * Phone HUD's 74 % one are the same specificity: only the `not-in-data-[phone-hud]` guard keeps the Phone HUD's.
 * Legibility is checked in numbers: removing the blur never changes a plate's contrast over an evenly lit backdrop,
 * only stops it softening the bright detail in one, so the check is that the worst backdrop there is (a white sky or
 * kerb filling the plate) still clears WCAG AA for the HUD's words.
 *
 *   node scripts/verify/run-verify.mjs hud-glass-blur
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { HUD_GLASS, HUD_GLASS_FLAT } from '../../src/components/hud/hud-format';
import { PHONE_HUD_ATTR, TOUCH_DRIVE_ATTR } from '../../src/lib/settings/hud-layouts';
import { SCRIM } from '../../src/components/ui/styles';

const root = resolve(__dirname, '../..');
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(76)} ${detail}`);
  if (!ok) failures.push(name);
};

/* ------------------------------------------------------------------ the rule as the HUD's components receive it */

const classes = HUD_GLASS.split(/\s+/).filter(Boolean);
const flat = HUD_GLASS_FLAT.split(/\s+/).filter(Boolean);

check('the glass plate still carries the desktop blur and its 84 % void', classes.includes('backdrop-blur-[8px]') && classes.includes('bg-lc-void/84'));
check('… and every blur-less rule is part of it', flat.every((c) => classes.includes(c)), `${flat.length} classes`);
check(
  'nothing in the blur-less rule applies without a variant (desktop driving is untouched)',
  flat.every((c) => c.includes(':')),
  flat.filter((c) => !c.includes(':')).join(' ') || 'all variant-guarded',
);

check('a coarse pointer (phone, tablet) drops the blur', flat.includes('pointer-coarse:backdrop-blur-none'));
check('the touch driving controls drop it too', flat.includes(`in-data-[${TOUCH_DRIVE_ATTR.replace(/^data-/, '')}]:backdrop-blur-none`), TOUCH_DRIVE_ATTR);
check('the Phone HUD still drops it as before', classes.includes(`in-data-[${PHONE_HUD_ATTR.replace(/^data-/, '')}]:backdrop-blur-none`), PHONE_HUD_ATTR);

const thicker = flat.filter((c) => /bg-lc-void\//.test(c));
check('the blur-less plate takes the void to 88 %', thicker.length === 2 && thicker.every((c) => c.endsWith('bg-lc-void/88')), thicker.join(' '));
check(
  '… and never under the Phone HUD, whose plate stays 74 % (#333)',
  thicker.every((c) => c.includes('not-in-data-[phone-hud]')) && classes.includes('in-data-[phone-hud]:bg-lc-void/74'),
);
check('one blur-less rule per condition, no stray leftovers', flat.length === 4, flat.join(' '));

/* ------------------------------------------------- every live HUD plate that hand-rolls the glass takes the rule */

// The HUD's own plate blur. Anything else (the pre-race show's `backdrop-blur-sm`, a layout's `backdrop-blur-none!`)
// is not a telemetry plate and is left alone.
const PLATE_BLUR = 'backdrop-blur-[8px]';
const HUD_FILES = [
  'src/components/hud/hud-format.ts',
  'src/components/hud/LapSummary.tsx',
  'src/components/F1TelemetryHud.tsx',
];
const strays: string[] = [];
for (const rel of HUD_FILES) {
  const text = read(rel);
  if (!text.includes(PLATE_BLUR)) continue;
  // hud-format.ts is where the rule lives; everywhere else must pull it in
  if (rel.endsWith('hud-format.ts') ? !text.includes('HUD_GLASS_FLAT =') : !text.includes('HUD_GLASS_FLAT')) strays.push(rel);
}
check(`every file writing ${PLATE_BLUR} by hand takes the blur-less rule`, strays.length === 0, strays.join(' ') || HUD_FILES.length + ' files');

const lapSummary = read('src/components/hud/LapSummary.tsx');
const lapPlates = lapSummary.split(PLATE_BLUR).length - 1;
const lapFlat = lapSummary.split('${HUD_GLASS_FLAT}').length - 1;
check('each of the lap chip\'s own plates takes it', lapPlates > 0 && lapFlat === lapPlates, `${lapFlat}/${lapPlates}`);

/* ------------------------------------------------------- the attribute TouchControls puts on <html> while it is up */

const touch = read('src/components/hud/TouchControls.tsx');
check('TouchControls sets the attribute while it is mounted', touch.includes(`setAttribute(TOUCH_DRIVE_ATTR, "")`));
check('… and takes it off again when it goes', touch.includes('removeAttribute(TOUCH_DRIVE_ATTR)'));
check('… from the one definition, not a copy of the string', touch.includes('TOUCH_DRIVE_ATTR') && !touch.includes(`"${TOUCH_DRIVE_ATTR}"`));

/* --------------------------------------------- menus, the pause menu, the results and the modals keep their blur */

// A screen blurs either with its own `backdrop-blur-*` or through one of the shared scrims (`lc-scrim-dialog`,
// `lc-scrim-menu`: globals.css), which carry their blur in a token. The scrims are checked first: each must blur by a
// real amount, unconditionally, and nothing in the stylesheet may take that blur off on a touch screen.
const globalsCss = read('src/app/globals.css');
// Comments may name the scrims and their tokens freely: every scrim check reads the stylesheet without them
const uncommented = globalsCss.replace(/\/\*[\s\S]*?\*\//g, '');
const SCRIMS = ['lc-scrim-dialog', 'lc-scrim-menu'] as const;
for (const scrim of SCRIMS) {
  const body = new RegExp(`@utility\\s+${scrim}\\s*\\{([^}]*)\\}`).exec(uncommented)?.[1] ?? '';
  const blurVar = `--${scrim}-blur`;
  const amount = new RegExp(`${blurVar}:\\s*(\\d+(?:\\.\\d+)?)px\\s*;`).exec(uncommented)?.[1];
  const blurs =
    body.includes(`backdrop-filter: blur(var(${blurVar}))`) && body.includes(`-webkit-backdrop-filter: blur(var(${blurVar}))`);
  check(`the shared ${scrim} blurs (${amount ?? '?'} px) with no condition around it`, blurs && Number(amount) > 0);
  // A second declaration of the amount (in a media query, under a data attribute) could set it to 0 somewhere
  const declared = uncommented.match(new RegExp(`(?<![\\w-])${blurVar}\\s*:`, 'g'))?.length ?? 0;
  check(`… and ${blurVar} is declared once, so nothing sets it to 0 somewhere`, declared === 1, `${declared} declaration(s)`);
  // Any rule naming the scrim class again (a media query, a data-attribute guard) could switch its blur off somewhere.
  // The class only: not its `--lc-scrim-*` variables
  const mentions = uncommented.match(new RegExp(`(?<![\\w-])${scrim}(?![\\w-])`, 'g'))?.length ?? 0;
  check(`… and globals.css never names ${scrim} a second time to switch the blur off`, mentions === 1, `${mentions} mention(s)`);
}
// The dialogs (Modal, ConfirmDialog) draw no scrim of their own: they sit on the shared dialog base, Overlay.tsx, which
// puts a shared scrim behind every dialog unless told `scrim="none"`. So the base is checked first: its default is the
// dialog scrim, it draws it through SCRIM (styles.ts), and SCRIM names the two scrims checked above.
const overlaySrc = read('src/components/ui/Overlay.tsx');
const overlayScrims =
  /scrim\s*=\s*"dialog"/.test(overlaySrc) &&
  overlaySrc.includes('SCRIM[scrim]') &&
  SCRIM.dialog === 'lc-scrim-dialog' &&
  SCRIM.menu === 'lc-scrim-menu' &&
  !overlaySrc.includes('HUD_GLASS') &&
  !overlaySrc.includes('pointer-coarse:backdrop-blur-none');
check('the dialog base (Overlay) puts a shared scrim behind every dialog by default', overlayScrims, `SCRIM.dialog = ${SCRIM.dialog}`);
const KEEPS_BLUR = [
  'src/components/hud/PauseMenu.tsx',
  'src/components/ui/Modal.tsx',
  'src/components/ui/ConfirmDialog.tsx',
  'src/components/menu/FirstRunWizard.tsx',
  'src/components/settings/SettingsScreen.tsx',
  'src/components/career/CareerScreen.tsx',
];
for (const rel of KEEPS_BLUR) {
  const text = read(rel);
  // A scrim named only in a comment draws nothing (`//` after a colon is a URL, not a comment)
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  const scrimmed = SCRIMS.some((s) => new RegExp(`(^|[\\s"'\`])${s}([\\s"'\`]|$)`, 'm').test(code));
  // Rendered on Overlay with its scrim left on
  const onOverlay = /<Overlay\b/.test(code) && !/\bscrim=\{?\s*["'`]none/.test(code) && overlayScrims;
  const blurred = /backdrop-blur-(?!none)/.test(code) || scrimmed || onOverlay;
  const untouched = !text.includes('HUD_GLASS') && !text.includes('pointer-coarse:backdrop-blur-none');
  check(
    `${rel.split('/').pop()} keeps its blur on every device`,
    blurred && untouched,
    scrimmed ? 'shared scrim' : onOverlay ? 'shared scrim, through Overlay' : 'own backdrop-blur',
  );
}
// The race results draw an opaque screen, so there is no blur there to keep or lose
const results = read('src/components/hud/RaceResults.tsx');
check('the race results take no HUD glass (nothing to lose)', !results.includes('backdrop-blur') && !results.includes('HUD_GLASS'));

/* ----------------------------------------------------------- what Tailwind actually compiles the rule down to */

/** One rule as Tailwind emitted it: its selector, the at-rules around it, and every declaration in or under it */
type Emitted = { selector: string; around: string[]; decls: string[]; order: number };

/** The HUD's glass as Tailwind emits it, built from the candidates alone (no project scan, so it stays quick) */
async function compiled(): Promise<Emitted[]> {
  const source = [
    '@import "tailwindcss" source(none);',
    `@source inline("${[...classes].join(' ')}");`,
    '@theme { --color-lc-void: #08090d; }',
  ].join('\n');
  const out = await postcss([tailwind({ base: root })]).process(source, { from: join(root, 'scripts/verify/hud-glass.probe.css') });
  const rules: Emitted[] = [];
  out.root.walkRules((rule) => {
    // Only the at-rules that decide whether the rule applies: @layer groups them but gates nothing
    const around: string[] = [];
    for (let p = rule.parent; p && p.type !== 'root'; p = p.parent) {
      const at = p.type === 'atrule' ? (p as postcss.AtRule) : null;
      if (at && at.name !== 'layer') around.unshift(`@${at.name} ${at.params}`.trim());
    }
    // Nested @supports blocks hold the same property again, so take every declaration in the rule's whole subtree
    const decls: string[] = [];
    rule.walkDecls((d) => {
      decls.push(`${d.prop}: ${d.value}`);
    });
    rules.push({ selector: rule.selector, around, decls, order: rules.length });
  });
  return rules;
}

async function main(): Promise<void> {
  const css = await compiled();
  const forClass = (name: string) => css.filter((r) => r.selector.includes(name.replace(/([:[\]/.])/g, '\\$1')));
  const sets = (r: Emitted, decl: RegExp) => r.decls.some((d) => decl.test(d));

  // The desktop plate: the blur is set outside any media query, so a mouse-driven screen still gets it
  const base = forClass('backdrop-blur-[8px]');
  check(
    'Tailwind emits the 8 px plate blur unconditionally',
    base.length === 1 && base[0].around.length === 0 && sets(base[0], /^--tw-backdrop-blur: blur\(8px\)$/),
    base.map((r) => r.around.join(' ')).join('|') || 'no at-rule around it',
  );

  const coarse = forClass('pointer-coarse:backdrop-blur-none');
  check(
    '… and clears it inside @media (pointer: coarse)',
    coarse.length === 1 && coarse[0].around.join(' ') === '@media (pointer: coarse)' && sets(coarse[0], /^--tw-backdrop-blur:\s*$/),
    coarse.map((r) => r.around.join(' ')).join('|'),
  );

  const touchOff = forClass('in-data-[touch-drive]:backdrop-blur-none');
  check(
    `… and under [${TOUCH_DRIVE_ATTR}]`,
    touchOff.length === 1 && touchOff[0].selector.includes(`[${TOUCH_DRIVE_ATTR}]`) && sets(touchOff[0], /^--tw-backdrop-blur:\s*$/),
    touchOff[0]?.selector.slice(0, 70) ?? 'missing',
  );

  // The 88 % plate and the Phone HUD's 74 % one are the same one class of specificity, and the 88 % rules are emitted
  // last, so only their :not() guard keeps a phone on 74 %. This catches that guard being dropped.
  const eighty8 = css.filter((r) => /bg-lc-void\\\/88/.test(r.selector));
  const seventy4 = css.filter((r) => /bg-lc-void\\\/74/.test(r.selector));
  check('the 88 % plate is emitted for both conditions', eighty8.length === 2, `${eighty8.length} rules`);
  check(
    `… each guarded by :not(:where([${PHONE_HUD_ATTR}] *)) so a phone keeps 74 %`,
    eighty8.length === 2 && eighty8.every((r) => r.selector.includes(`:not(:where([${PHONE_HUD_ATTR}]`)),
    eighty8.map((r) => r.selector.replace(/^.*?(:not.*)$/, '$1')).join(' | ') || 'unguarded',
  );
  check(
    'the Phone HUD\'s 74 % plate is still emitted, and the 88 % rules come after it',
    seventy4.length === 1 && eighty8.every((r) => r.order > seventy4[0].order) && sets(seventy4[0], /74%/),
    `74 % at ${seventy4[0]?.order}, 88 % at ${eighty8.map((r) => r.order).join(' and ')}`,
  );

  /* ------------------------------------------------------------------------------ legibility without the blur */

  // The palette as the game defines it, so the check follows a colour that moves. A semantic name is written once per
  // palette (the default, then the colour-blind ones), so every value it takes is kept and all of them are checked.
  const hues = new Map<string, string>();
  const semantic = new Map<string, string[]>();
  for (const [, name, value] of read('src/app/globals.css').matchAll(/--color-lc-([a-z0-9-]+):\s*(#[0-9a-f]{6})\s*;/gi)) {
    hues.set(name, value.toLowerCase());
  }
  for (const [, name, value] of read('src/app/palette.css').matchAll(/--lc-sem-([a-z0-9-]+):\s*var\(--color-lc-([a-z0-9-]+)\)\s*;/g)) {
    semantic.set(name, [...(semantic.get(name) ?? []), value]);
  }
  /** Every hex a semantic token takes, across the default palette and the colour-blind ones */
  const hexesOf = (name: string): string[] => (semantic.get(name) ?? [name]).map((hue) => hues.get(hue) ?? '');

  const rgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
  const srgb = (c: number) => (c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
  const luminance = (c: [number, number, number]) => 0.2126 * srgb(c[0]) + 0.7152 * srgb(c[1]) + 0.0722 * srgb(c[2]);
  const contrast = (a: [number, number, number], b: [number, number, number]) => {
    const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (l1 + 0.05) / (l2 + 0.05);
  };
  const voidHex = hues.get('void') ?? '';
  /** The plate as it composites over a backdrop of this grey, at this void alpha */
  const plate = (alpha: number, grey: number): [number, number, number] =>
    rgb(voidHex).map((v) => alpha * v + (1 - alpha) * grey) as [number, number, number];

  check('the palette read from the stylesheets', /^#[0-9a-f]{6}$/.test(voidHex) && hues.size > 20 && semantic.size > 5, `void ${voidHex}, ${hues.size} hues, ${semantic.size} semantic`);

  // The HUD's words: primary text, body copy and the 9 px label (`HUD_LBL`), which is the smallest and dimmest
  const WORDS = ['chalk', 'fog', 'slate'] as const;
  const AA = 4.5;
  const WHITE = 255; // a blown-out sky or a white kerb filling the plate: the worst backdrop there is

  for (const token of WORDS) {
    const hex = hues.get(token) ?? '';
    const was = contrast(rgb(hex), plate(0.84, WHITE));
    const now = contrast(rgb(hex), plate(0.88, WHITE));
    check(`${token} on the blur-less plate over a white backdrop clears AA`, now >= AA, `${was.toFixed(2)}:1 at 84 % -> ${now.toFixed(2)}:1 at 88 %`);
  }
  const slateWas = contrast(rgb(hues.get('slate') ?? ''), plate(0.84, WHITE));
  check('the brighter label also clears AA at the previous opacity', slateWas >= AA, `${slateWas.toFixed(2)}:1 at 84 %`);

  // Over every backdrop, not just the worst one
  let worstWord = { token: '', grey: 0, ratio: Infinity };
  for (let grey = 0; grey <= 255; grey++) {
    for (const token of WORDS) {
      const ratio = contrast(rgb(hues.get(token) ?? ''), plate(0.88, grey));
      if (ratio < worstWord.ratio) worstWord = { token, grey, ratio };
    }
  }
  check('every HUD word clears AA over every backdrop', worstWord.ratio >= AA, `worst ${worstWord.token} ${worstWord.ratio.toFixed(2)}:1 over grey ${worstWord.grey}`);

  // Nothing gets harder to read: the blur-less plate is never meaningfully lighter than today's
  let lighter = 0;
  for (let grey = 0; grey <= 255; grey++) lighter = Math.max(lighter, luminance(plate(0.88, grey)) - luminance(plate(0.84, grey)));
  check('the blur-less plate is never lighter than the blurred one', lighter <= 2e-4, `at most +${lighter.toExponential(2)} luminance`);

  // The identity hues (best purple, loss crimson) sit under AA over a blown-out backdrop at every alpha, today's
  // desktop 84 % included. That is not this rule's doing and they never carry their meaning alone (DESIGN.md §1.5):
  // the check is only that the blur coming off does not make them worse.
  for (const token of ['best', 'loss', 'gain', 'caution', 'info', 'cold', 'ideal', 'hot'] as const) {
    const each = hexesOf(token).map((hex) => ({ hex, was: contrast(rgb(hex), plate(0.84, WHITE)), now: contrast(rgb(hex), plate(0.88, WHITE)) }));
    check(
      `the ${token} hue reads no worse without the blur, in every palette`,
      each.length > 0 && each.every((c) => c.now >= c.was),
      each.map((c) => `${c.hex} ${c.was.toFixed(2)}->${c.now.toFixed(2)}`).join(', '),
    );
  }

  if (failures.length) {
    console.error(`\n${failures.length} HUD glass blur check(s) failed:\n  ${failures.join('\n  ')}`);
    process.exit(1);
  }
  console.log('\nAll HUD glass blur checks passed.');
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
