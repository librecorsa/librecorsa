# LibreCorsa design: "Racing Line"

This document defines the visual language across every LibreCorsa screen: site pages, title menu, Settings, pause menu, first-run setup, Garage, results, and the in-race HUD. Tokens and role classes live in `src/app/globals.css`, semantic colours in `src/app/palette.css`, and shared components in `src/components/ui/` (every component, size, and state is previewed on the development-only `/kit` page). `npm run check-ui` (advisory, not part of CI) catches what typechecking cannot: raw hex values in classes, hand-typed glyphs used as icons, text below the minimum size, off-scale border radii, raw z values on fixed layers, arbitrary text sizes in menus, and durations off the motion scale. When the code and this document disagree, fix one of them rather than introducing a third style.

## 1. Principles

1. **The track is the hero.** UI floats on frosted glass over the live 3D scene. Menus dim and blur the scene; they never replace it with a flat page.
2. **One focus colour.** Acid volt `#CCFF00` marks active focus: the focused entry fills with volt and void ink. Only the primary button, the player's own row, and the gear tile share a volt fill. Selected values are lit white, never volt (§6 "Chosen"), so the focus cursor remains the single bright element on any panel.
3. **Words are italic, numbers are mono.** Display text uses Chakra Petch bold italic in capitals, UI copy uses Geist, and every number, label, and key cap uses Geist Mono with tabular figures.
4. **Every input, always.** Every screen works with a controller, keyboard, and mouse, showing prompts for the last active input device.
5. **Colour is never alone.** Every colour-coded state also carries a sign, drawn arrow, or label (− / +, a `Trend` arrow, Hot, PB, +1 lap).
6. **Lists grow.** Every content picker (cars, circuits, liveries, presets) is a full browser with search, category filters with counts, sorting, a scrolling grid with sticky group headers, favourites, recents, and download state. Categories come from data, never hard-coded tabs.

## 2. Colour

Tokens are Tailwind theme colours (`bg-lc-volt`, `text-lc-slate`, `border-lc-line`; in CSS `var(--color-lc-*)`). Never put raw hex or `rgb()` values in a component.

| Token | Hex | Use |
|---|---|---|
| `lc-volt` | `#CCFF00` | Focus cursor, primary screen action, player markers (own row, own map dot, gear tile) |
| `lc-volt-hi` / `lc-volt-dim` | `#D9FF33` / `#99BF00` | Hovered and pressed volt |
| `lc-crimson` | `#FF2A3C` | Raw hue: soft compound, danger actions |
| `lc-cyan` | `#00E5FF` | Raw hue: GT3 class, wet compound and wet track, sector 1 |
| `lc-purple` | `#B845FF` | Raw hue: prototype class |
| `lc-green` | `#00E676` | Raw hue: intermediate compound |
| `lc-amber` | `#FFB300` | Raw hue: medium compound, road class |
| `lc-pink` | `#FF6B8A` | Raw hue: open-wheel class, sector 3 |
| `lc-azure` | `#4DA6FF` | Raw hue: Hypercar class; gain, cold and throttle in the red-green palettes |
| `lc-tangerine`, `lc-copper` | `#FF8A1F`, `#D98162` | Colour-blind palettes only |
| `lc-crimson-hi`, `lc-purple-hi` | `#FC5D6C`, `#C772FE` | Text on a 12% crimson or purple fill (soft and outline badges); `lc-best-ink` / `lc-loss-ink` follow the active palette |
| `lc-well` | `#050608` | Inset wells inside a card (inputs, stat tiles) |
| `lc-void` | `#08090D` | Canvas, ink on volt |
| `lc-carbon` | `#11131A` | Panels, cards |
| `lc-titanium` | `#1B1F2B` | Raised controls, slider track, inactive switch |
| `lc-line` | `#262B3D` | Hairlines inside a sheet, selected fill |
| `lc-keyline` | `#3A4157` | Key caps, prompt outlines, hovered hairlines |
| `lc-dim` | `#5B6275` | Placeholders, disabled text, neutral chart lines |
| `lc-slate` | `#8E96AA` | Labels, secondary text |
| `lc-fog` | `#C5CBD8` | Body copy on dark sheets |
| `lc-chalk` | `#F5F7FA` | Primary text, selected state |

**Semantic tokens** (`palette.css`) map colour to meaning so colour-blind palettes update every surface at once. Use semantic tokens, never raw hues, whenever colour communicates state:

| Token | Standard | Means |
|---|---|---|
| `lc-gain` | green | Faster, personal best in a race, connected, success |
| `lc-loss` | crimson | Slower, invalid lap, error |
| `lc-best` | purple | Session or overall best (when driving alone, a personal best is the session best) |
| `lc-caution` | amber | Warnings, yellow flag |
| `lc-info` | cyan | Information, ERS and aero, DRS open |
| `lc-cold` / `lc-ideal` / `lc-hot` | cyan / green / crimson | Tyre and brake temperatures |
| `--lc-sem-throttle` / `--lc-sem-brake` | green / crimson | Pedal traces |

`html[data-palette="protan" | "deutan"]` remaps gain and loss to azure and tangerine, best to copper, and the working window to chalk; `tritan` remaps caution, info, and cold (keeping best purple, distinct from info). Volt is unaffected and stays volt in every palette. Raw hues are reserved for fixed identities rather than state (car classes, tyre compounds, flags, driver colours). Code-driven canvas, Three.js, and SVG elements cannot read CSS variables directly and call `tokenColor("gain")` (`src/components/ui/token-color.ts`) when drawing.

Fixed identities: car classes are open-wheel pink, GT3 cyan, Hypercar azure, prototype purple, and road amber (no class uses volt); tyre compounds are soft crimson, medium amber, hard chalk, intermediate green, and wet cyan; a wet track is cyan rather than personal-best green; the blue flag carries a diagonal chalk stripe.

## 3. Type

Fonts are loaded in `src/app/layout.tsx` and self-hosted via `next/font/local` (`src/app/fonts/`): Chakra Petch for squared motorsport display headings, Geist for neutral UI text, and Geist Mono for timing data. Sizes are fixed in px, with one class per role:

| Role | Class | Spec |
|---|---|---|
| Screen title | `lc-h1` | Chakra Petch 700 italic caps, 44 px / 0.95 (phones 28) |
| Panel title | `lc-h2` | Same, 34 px / 1 (phones 24) |
| Card title | `lc-h3` | Same, 18 px / 1.1, chalk |
| Display, button and tab text | `lc-disp`, `lc-title` | Chakra Petch 700 italic caps; hero sizes, buttons, tabs, the gear |
| Row label | `lc-row-label` | Geist 600, 15 px / 1.25, chalk |
| Body | `lc-body` | Geist 400, 14 px / 1.45, fog (16 px on reading pages, ~68 characters per line) |
| Hint | `lc-hint` | Geist 400, 12 px / 1.4, slate |
| Field label | `lc-field-label` | Geist 500, 13 px, sentence case, fog (label above a field) |
| Label | `lc-lbl` | Geist Mono 600, 11 px, 0.16em, caps, slate (table headers and inline meter names only; never above a field or block) |
| Chip text | `lc-chip-text` | Geist Mono 800, 11 px, 0.08em, caps |
| Data | `lc-data`, `lc-mono` | Geist Mono with tabular figures: lap times, gaps, speeds, values |
| HUD label | `lc-hud-lbl` | Geist Mono 700, 9 px, 0.18em, caps, slate |

When a part needs a plain size without a role's family, weight or colour, it takes a size role. A size role sets the font size and a default line height; a `leading-*` on the same element wins over that default.

| Size role | Class | Size / line height |
|---|---|---|
| UI | `text-lc-ui` | 14 px / 1.375 |
| Small UI | `text-lc-ui-sm` | 13 px / 1.375 |
| Caption | `text-lc-caption` | 12 px / 1.4 |
| Micro | `text-lc-micro` | 11 px / 1.3 |

The display roles are the larger sizes screens kept writing by hand, as size roles: a size and a default line height only, so the face comes from the element (`lc-title text-lc-tile`, `lc-data text-lc-stat`, `lc-disp text-lc-hero`). /kit shows them under Additions.

| Display role | Class | Size / line height | Where |
|---|---|---|---|
| Row label, large | `text-lc-row-lg` | 16 px / 1.25 | A nav list's entries (NavList), a hub row's name |
| Tile title | `text-lc-tile` | 17 px / 1.25 | A media tile's name (MediaTile), a choice card's name |
| Stat numeral | `text-lc-stat` | 20 px / 1 | A stat's figure in a profile or a summary (starts, wins, points) |
| Panel title | `text-lc-panel` | 24 px / 1.1 | A dialog's or side panel's own title; a screen's panels keep `lc-h2` |
| Hero title | `text-lc-hero` | 44 px / 0.95 | A hero line: a big place, a code to read out; `lc-h1`'s size without its face |

A phone or short-screen step down stays a variant on the same element (`text-lc-tile phone:text-lc-row-lg`). 15 px is `lc-row-label`'s own size and has no size role.

Menu text takes a role class or a size role, not an arbitrary `text-[Npx]`; `npm run check-ui` lists the ones left. The HUD keeps its own sizes.

Scripts the UI fonts do not draw (Chinese, Korean, Arabic) keep the display font upright, and Arabic takes no tracking, since its letters join: inside any element in Arabic, not only when the whole page is (`:lang(ar)`), so a part marked `lang="ar"` before `<html lang>` is set is drawn as it will be.

Size floors: nothing below 11 px in menus or pages, and nothing below 9 px in the HUD. Because Geist has no true italic, never italicise Geist copy. Write copy in sentence case; display classes apply capitals rather than typing in uppercase. The wordmark's letters are outlined paths (`src/components/ui/logo/geometry.ts`), not a font.

## 4. Shape

| Token | Radius | Use |
|---|---|---|
| `rounded-lc-sheet` | 16 px | A sheet over the scene |
| `rounded-lc-card` | 12 px | A card inside a sheet |
| `rounded-lc-tile` | 10 px | Choice tiles, picture tiles, HUD panels |
| `rounded-lc-row` | 8 px | Setting rows, wells, text fields |
| `rounded-lc-nub` | 5 px | Badges, small tiles, and thumbnails inside a panel |
| `rounded-lc-action` | 8 px | Buttons, icon buttons, selects, toasts |
| `rounded-lc-pill` | 6 px | Segments, tabs, the rail's small links, and the chosen marker that slides between them |
| `rounded-lc-track` | 10 px | The groove a group of controls sits in (segmented, tab strip, stepper) |
| `rounded-lc-cap` | 4 px | Key caps |
| `rounded-lc-knob` | round | Switches and their knobs, round step buttons, the play disc, medals |
| `rounded-full` | round | Dots, avatars and physical pad buttons only |

Choose a radius by the role of the control. Reserve circles for physical controls, avatars and indicators.

The finish is light and shade on the inside of a part, so nothing moves and no ring is clipped: a lit 1 px top edge on raised parts (`inset-shadow-lc-edge` on cards and tiles, `-volt-edge` on volt), a soft groove along the top of recessed ones (`inset-shadow-lc-groove`: wells, tracks, fields), and a lower lip on key caps (`inset-shadow-lc-key`). Chamfered corners (45° cuts drawn with `corner-shape: bevel`) and a hybrid of cuts and rounds were prototyped on `/kit` and rejected in favour of these rounds: the shape language is round. Never draw a shape with `clip-path`, which cuts off the volt cursor's ring and halo.

Standard heights: buttons 52 / 44 / 36 px (`lg` / `md` / `sm`), setting rows 52 px, tabs and segments 40 px (36 px small), badges 28 / 24 / 20 px (16 px in the HUD), key caps 22 px, switches 30 px. Every touch target must be at least 44 px regardless of its visual size.

Layers, lowest to highest (`--z-lc-*`, written `z-(--z-lc-menu)` or taken from `Z` in `styles.ts`):

| Tier | z | What sits there |
|---|---|---|
| `hud` | 10 | The driving HUD |
| `touch` | 20 | Touch pads |
| `toast` | 30 | Toasts, the camera and drive mode calls |
| `overlay` | 40 | The seat panel, the replay bar |
| `shell` | 40 | The title menu, pause menu and showroom |
| `prompt` | 45 | Pairing, seat, stall and triple screen prompts, the sound hint |
| `menu` | 50 | Settings, setup, career, the HUD layout editor, and the compile cover a choice there brings up |
| `results` | 60 | The podium, the pre-race show, now playing, the car rule notice |
| `loading` | 70 | The loading screen |
| `broadcast` | 75 | A broadcast feed's card between races |
| `notice` | 80 | Dialogs and errors that must sit over everything |

A fixed layer always takes a tier. A raw `z-*` only orders siblings inside one part.

## 5. Surfaces

- **Sheet** (`Sheet`, `.lc-glass`): `rgba(12,14,20,0.76)`, 1 px `white/9` border, `blur(20px)`, `shadow-lc-sheet`. Use one per screen region over the live scene.
- **Card** (`Card`): carbon at 82%, `white/9` border, no blur, no shadow. Holds content inside a sheet, headed by a plain title (`title=`), never a dot with tracked caps. Never nest a card inside a card; use a well for sub-groups.
- **Well** (`Well`): `lc-well` with an `lc-line` hairline, used for inputs, stat tiles, and readouts.
- **HUD plates** come in two families:
  - **Hard plates** (Blade, the default; Trackside, Pit wall, Endurance, Racing line): void at ~90%, no radius, no border, no blur, at most one 45° outer corner cut, and the logo's 12° slant on tags, tabs, and the gear tile. Readouts may sit directly on the scene with a text shadow or soft scrim where a plate would feel too heavy (Trackside).
  - **Glass plates** (Telemetry, Minimal, GT-like, F1-like): void at 84%, `white/10` border, `blur(8px)`, `shadow-lc-pop`.
- **Scrims** dim and blur the scene behind a layer that covers the whole screen. There are two, each a utility that carries its dim and its blur together (`SCRIM` in `styles.ts`):
  - `lc-scrim-dialog`: void at 72%, `blur(6px)`. Behind a modal or a confirmation, where the screen underneath stays readable.
  - `lc-scrim-menu`: void at 88%, `blur(12px)`. Behind a full-screen menu over the live scene.
  - Take one of these rather than a hand-picked void opacity and blur. The race results draw an opaque screen and take neither.
- Use the `white/9`–`white/10` hairline directly over the scene, and `lc-line` inside a sheet.
- **Glass that fades**: a backdrop blur reads only what lies behind it inside its nearest ancestor with opacity under 1 (or a filter, a mask, a clip-path, a blend mode). A sheet inside a box that fades is drawn unblurred for the length of the fade and blurs with a jump at its end. Fade the glass element itself, never a box round it: its own opacity keeps its blur. `ScreenTransition glass` does this for a changing screen (the layer only moves, each direct child fades on its own); an entrance animation on a glass element itself (`lc-toast-in`, `lc-panel-in`) is fine; a held opacity animation on a wrapper is not (`backwards`, never `both`).

## 6. Components (`src/components/ui/`)

One component per job: screens never draw bespoke buttons, chips, toggles, tabs, sliders, key caps, badges, or icons.

- **Chosen and cursor.** Selected values use chalk text on `lc-line` with a white hairline (pills, segments, tabs) or a 1.5 px white border with a check mark (tiles). The focus cursor uses a volt fill on pills and a volt border plus halo on tiles and rows, always taking precedence over the chosen state. A completed primary action ("Current car") renders as a neutral status with a check mark, not a dimmed volt button. In `Segmented`, `Tabs` and `NavList` the chosen fill is one marker under the options (`useSlidingIndicator`) that glides to a new choice; the cursor's volt stays the option's own.
- **States.** Every control has rest, hover (a step lighter, never volt), cursor (volt), pressed (a short detent in, released on the spring), chosen, disabled (40 %, or slate on titanium with a reason) and, where it applies, loading and error. Kit sheets force the cursor with `forceCursor` (or `forceCursorOn`), `RailRow` and `HeroAction` included.
- **Button** / **IconButton**: `primary` (volt, one per view), `secondary`, `ghost`, `danger`. Places an optional key cap or pad glyph on the left; `loading` preserves width; `disabledReason` keeps a blocked action focusable and explains why. Passing `href` renders a link (`native` for files, mailto links, and the game entry).
- **SettingRow**: label and one-line hint on the left, single control on the right, with the focus cursor ringing the entire row. Modified rows show a dot (its word, "Changed", in a Tooltip under the pointer or a held finger, and for screen readers in its own text) and can be reset via pointer or Tab (clicking the reset button), or via Delete / pad X in Settings and the Garage (listed in the prompt bar while focused). The first-run wizard can hide fine adjustments. Settings exposes every applicable row and indexes it for search.
- **Toggle**, **Slider**, **Stepper**, **Segmented** (2 to 5 short options), **Select** (longer lists), **OptionTile** (choices needing a description or a picture; see below), **TextField** (label above; `multiline`). Use tiles or a select for expensive changes that should commit once.
- **OptionTile with a `picture`**: a choice the player can see (the device, the assists, a weather) is a card with the picture edge to edge over its title, `sm` for many side by side, `md`, or `lg` for a screen's one choice; on a phone the picture stands at the tile's start. What the player will see in the game (a weather, an hour, a camera, the assists) is a photograph taken in it: `public/menu/`, one car and one view for each set, so two tiles differ by what the choice changes; `scripts/render/menu-shots.mjs` takes them again when the look of the game changes. A device (the keyboard, the controller, the wheel, the phone) is drawn in code (`src/components/menu/art/`): flat menu tones in a few clean steps of light, chalk for what the choice is about. No glows, gradients, textures or brand logos.
- **Tabs** (LB / RB or Q / E at the ends; `wrap` for many tabs in a narrow pane), **NavList** (vertical category list; an entry's name shows in a tooltip while it is cut short or kept for screen readers, never a native `title`), **Disclosure** (secondary detail whose title states what is inside or how many items are active).
- **MediaTile**: the standard image tile for cars, circuits, and liveries across both the site and the simulator. A name it cuts short shows in full in a Tooltip (shown only while it is cut; the accessible name has all of it), never a native `title`; `tooltip` gives words of your own instead (always shown) or `false` for none. It takes a `ref` (or `controlProps.ref`) and a wrapper's handlers on its own button or link, so `<Tooltip content="…"><MediaTile tooltip={false} … /></Tooltip>` works. `previewed` marks the tile whose detail shows elsewhere while the cursor moves on: the hover edge and a short bar along its foot, with `aria-current`, apart from the cursor's volt edge and chosen's white edge and check. `imageArrive` fades an `<img>` picture in once it has loaded and decoded (opacity only, an animation, `.lc-media-arrive`); one that loads within 60 ms (the cache) shows at once, and one that fails shows as it is. The frame's own transition now covers opacity as well as scale, so a picture fading in by the caller's own opacity change runs too.
- **Badge** family (`src/components/ui/badges/`): `FlagBadge`, `CompoundBadge`, `ClassTag`, `PositionBadge`, `PlayerTag`, `PenaltyBadge`, `QualityBadge`, `SessionBadge`, `DeltaBadge`, `StateBadge`, `SurfaceBadge`, `StatusDot`. Tones are semantic (`good`, `bad`, `best`, `warn`, `info`, `neutral`, `player`) and follow the active palette; fixed data colours pass through `{ color }`. Default variant is `soft`.
- **Icon** (`<Icon name>`): one glyph per concept, using Lucide where available and custom SVGs for racing concepts (`icons/custom/`). Never import `lucide-react` directly in screens, and never use Unicode glyphs or emoji as icons. Use `Trend` for gain and loss arrows.
- **Prompts** (`src/components/ui/prompts/`): `KeyCap` (drawn directional arrows), `PadGlyph` (monochrome Xbox, PlayStation, and generic sets; system buttons render as text), and `PromptBar` at the screen footer, displaying glyphs for the active input device with a reduced set on phones.
- **Standings** (`Standings.tsx`): `LeaderboardRow` (a timing tower line: the podium's metal at the leading edge, `PositionChange`, the player's line volt and tagged You, the fastest time purple behind a named stopwatch: never colour alone), `MedalBadge`, `AchievementTile`, `StreakTile`, and `Stagger` for a list that comes in one entry after another. Numbers that change take `RollingText` (a value stepped a notch at a time: steppers, slider read-outs, places) or `CountingNumber` (a total that jumps: credits, points).
- **Meter** (8 px track; `stacked` for long names), **Skeleton**, **EmptyState** (one sentence plus the action that fills the list), **Toast** (`ToastRegion` mounted inside its owning menu root; new messages go through `notify`, §11), **PromptPill**, **HoldToConfirm** and **ProgressBar** / **ProgressRing** (§11), **ConfirmDialog** (guards every destructive or session-restarting action, focusing the safe choice by default; its `info` tone explains instead, as in the Install app flow, with an info icon, the acknowledgement as the focused primary button, a ghost secondary choice, and `onDismiss` handling Esc, B, and backdrop clicks when the secondary choice does more than close).
- **Logo** (`LibreCorsaLogo`, `public/branding/`): generated from shared geometry via `npm run brand`. On light backgrounds, the wordmark is monochrome and the emblem carries the colour.
- **Layers**: the parts that come and go, each built once. A screen never hand-rolls its own portal, focus trap, Esc handler or positioning. All of them are shown on `/kit` (Motion and layers).
  - **Presence** (`usePresence`, `<Presence>`): keeps a part mounted through its exit and puts its state (`enter`, `open`, `exit`) on `data-state` for the motion classes (§10). It unmounts on a timer from `DURATION_MS`, never on `transitionend`, so it goes promptly when motion is reduced or off. Opening it again while it leaves turns the same element back.
  - **Overlay**: the one dialog base, under `Modal` and `ConfirmDialog`. It portals into the UI frame (the centre screen of three, or the centred frame of a 32:9 screen) and otherwise into the body, applying `.lc-ui-zoom` once. It draws a shared scrim (§5), traps Tab, puts the focus on `data-nav-default` (else the first control that is not a text field) and gives it back on close, to the opener or, if that has gone, to a control near it, never to the page. It takes Esc on `window` in the capture phase, ahead of the pause key, and runs its own menu navigation, so the screen below takes no input. B and Backspace dismiss it, and on a touch screen so does the system Back. Only the top layer takes Esc, Tab or a press on the scrim. Everything follows `open` at once; only the drawing outlives it, inert, unnamed, and drawn as it last was. No native `<dialog>`.
    - **`fieldEscape`** (Overlay and Modal) says what Esc does while one of its text fields has the cursor. `close` (default) closes, as it always has. `leave`: when the field holds an edit made since it took the cursor, the first Esc only leaves the field, onto the next control in the dialog that is not a field (else the one before), and the next Esc closes; an untouched field still closes at once. `clear`: a field with text is emptied by the first Esc (a search box), through its value setter and an `input` event so a controlled field hears it; an empty one closes. In either opt-in, an Esc that ends an input method's composition is left to the input method and closes nothing.
    - **`modal={false}`** is a card that does not hold the page (the browser advice notice). No scrim, no Tab trap, no first focus: the page behind stays usable, and the full-screen box round the card lets presses through (`layerClassName` places the card; default `items-end justify-center p-4`). It still enters and leaves with the dialog motion, is named with `role` and `aria-modal="false"`, and is a passive layer (`pushLayer(token, surface, { passive: true })` in layers.ts): it takes Esc while the cursor is in it, or while no dialog or list holding the page is open, so a dialog opened with it up, or one it came up over, takes its own Esc and keeps its Tab trap first. Esc in a text field on the page still only leaves the field. Tab or a press reaches it; inside it the menu navigation runs, B dismisses, and an arrow off its edge hands the cursor back to where it came from. On close the focus moves only if it was in the card. It plays no `open` or `close` cue (§12), and the centre's jump (Alt + N) still works while it is up (`holdingLayerCount()` leaves passive layers out).
  - **Popover**: a surface floating from an anchor, such as `Select`'s list or the driver badges' record card. It is placed below or above, flipped and shifted to stay 12 px inside the UI frame, sized in the anchor's zoom, and its start and end follow the anchor's writing direction. It closes on Esc (top layer only), a press outside it and its anchor, the page scrolling under it (`scroll="follow"` keeps it on the anchor instead), and the touch Back. One press closes one layer: a press on a dialog's scrim that closes a list open in it leaves the dialog open. Placing it again (a resize, the page scrolling) keeps where its content was scrolled to. It leaves the focus alone: a list that takes the D-pad runs its own `useFocusNav`.
  - **Tooltip**: a short label above a control, in place of `title` (which a pad or a touch screen never shows). It shows after the pointer rests for 400 ms, at once when the keyboard or pad cursor lands on the control, and on touch by holding it. Within 300 ms of one going, the next shows at once. It never takes the focus or the pointer, sits 10 px clear of the cursor ring, and goes when the cursor moves on, the control is pressed, Esc is pressed or the page scrolls. Its words are the control's `aria-describedby`, unless they only repeat its name. `onlyWhenCut={ref}` shows it only while the text in that element is cut short or kept for screen readers alone (a NavList entry on an icon rail or a phone's row, a tile's long name), measured as it would show, so a name already in view never pops up as the cursor passes. `IconButton` takes `title` (or `tooltip`) as one, and `Button` shows its `disabledReason` as one. **InfoTip** is the small (i) beside a label that does the same and toggles on a tap, for explanations a touch player needs.
  - **ScreenTransition**: content that changes in place (a title panel, the pause tabs, a settings tab, a wizard step), in place of remounting on a `key`. On a change of `id` the new content is there at once; when the focus was in the old content it moves in the same commit to the new content's `[data-nav-default]`, else its first control, so the cursor never lands on the page. The new content slides 8 px in from where it comes (`forward`, `back`, `lateral` by a tab's `index`, `rise`, or `fade`). The old content fades over the same box, out of the flow, inert and hidden. `stagger` brings direct children in one after another. `glass` keeps a glass sheet blurred through the change: the layer only moves and each direct child fades on its own (§5 Glass that fades), so make the sheet a direct child of the content. Put padding on `layerClassName`, not on the box, and keep the box free of a fixed height it relies on scrolling within. Both contents are in the page for about 100 ms, so an `id` in the content is there twice meanwhile: put it on a box outside the transition, or make it with `useId` inside the content that changes.

### The loading screen

`LoadingShell` (`src/components/menu/`) is its one layout. The route's placeholder, the wait for the circuit's data and the simulator's own `LoadingScreen` all draw it, so one hands over to the next with nothing moving.

- **The circuit is the picture.** `TrackRelief` draws it as a solid with its own heights (stretched by 4 at most, the same way for every circuit), its long way across the screen, on a faint floor grid. The road lights up in volt from the start line as far as the load has come, with numbered posts at the corners, and it turns a little as it goes. A hill climb runs from its start to its finish.
- **Volt belongs to the circuit.** The bar is `neutral` while it loads and `good` once ready, and the five start lights keep their crimson.
- **Places.** From `lg`: the logo and the circuit's name at the top, the circuit in the middle, the number, the start lights and the bar at the foot on the left, the tip and the makers on the right. The foot is a fixed height and the number keeps room for "100%", so nothing moves as lines come. Below `lg` it is one column; a landscape phone puts the circuit beside the words.
- **What may move.** Only the compositor's own work runs by itself (the bar's creep and its sheen), because the main thread is compiling shaders. The circuit eases to each new value and then stops drawing. Under reduced motion it neither eases nor turns.
- `verify-track-relief` checks that the drawing stays inside its box, and its numbers clear of each other, at every angle.

### To do

- **`.lc-glass` blurs only in Safari**: it declares `backdrop-filter` and then `-webkit-backdrop-filter`, and the CSS build keeps only the last, which Chrome and Firefox ignore. Every Sheet, Modal, ConfirmDialog, the lap summary, the race results and the career sheets are drawn without their 20 px blur there. Writing the prefixed line first (as the scrims do) restores it, but turns a 20 px blur on over the live race for the lap summary and the race results, so it waits on a decision about those two (they could take `backdrop-blur-none` as the HUD's plates do on touch). Until then, a sheet that must blur names it (`backdrop-blur-[20px]`), as /kit's glass demo does.
- **A swatch control** (a colour choice: a livery, a HUD accent) is asked for and not built.
- **A notification look that third-party HUD skins can theme** (the card's surface, ink and accent from a skin's variables) is asked for and not built.

## 7. Focus and navigation

- One focus model across all inputs: mouse hover focuses elements (`focusOnHover`), arrows / D-pad move focus, and Enter / A activates. A resting mouse never takes the focus, not even when the page scrolls or a panel reflows under it; after a controller or the keys, it takes a real movement (6 px) to bring hover back.
- **One push, one step** (`menu-gamepad.ts`): the stick counts its main axis only, presses at 0.6 and lets go below 0.4, turns only on a clear change, and the spring back of a let-go stick never moves. A D-pad diagonal is one direction.
- **Where a direction leads** (`nav-geometry.ts`, the same for stick, D-pad and arrows, by position on screen, so right-to-left needs nothing of its own): what is in line inside the same `data-nav-zone` first, then the next group that way; up / down with nothing in line take the next row of the group; otherwise the focus stays. Up / down never step sideways into the next column. The opposite press goes back where it came from.
- A held direction repeats and stops at the end of its group; leaving the group takes a new push. A held left / right that arrives at a slider, drop-down or segmented row does not change it.
- Entering a group lands on the nearest control, except where the current choice is what one expects: a tab strip, a segmented row, a rail (`data-nav-enter="choice"`) and a grid whose chosen card is in view (`data-nav-enter="in-view"`). A screen opening starts on `data-nav-default` (the loaded circuit's card, the Garage's car, or the race setup's Circuit row), never a text field.
- The focus is never lost: when its control goes away (a dialog closes, a list is filtered, a tab changes) it goes to the opener, else to the control nearest the old place. It lands wholly in view, clear of pinned bars (`data-nav-pinned`).
- Menu / Start triggers the screen's primary action (Drive on the title screen, Start race on race setup).
- Returning from a full-screen sub-view (such as Controls or a circuit reload) restores the originating panel and focused entry.
- Up / down moves between rows; left / right changes the focused row's value immediately. In Settings and the Garage, Delete / X resets the focused row to its default (elsewhere they do nothing; Tab reaches any row's reset button everywhere). Y on the keyboard or controller opens search in Settings. Wheel paddles switch tabs on supported bases. On portrait phones, choose a category to open it and use Back to return to the list. Tab remains the browser's focus key.
- LB / RB (Q / E) switch tabs or categories. B / Esc steps back exactly one level, never more.
- Input-holding rows highlight the full row with a 2 px volt outline at the row radius (`--radius-lc-row`), and 6% volt tint.
- Under controller input (`html[data-input="pad"]`), the focused element also gets a 5 px volt halo and soft glow.
- The prompt bar always reflects the active input device.

## 8. HUD

- Corner groups anchor to their corners and scale outward from them (`anchor()`), so HUD scaling never pushes elements off-screen.
- Whenever touch controls are active, every preset yields to the Phone HUD regardless of screen size, since touch pads occupy both bottom corners and the top-left.
- Beyond 2.4:1 aspect ratio (such as 32:9 ultrawides), the HUD stays within a centred 2.4:1 frame instead of pinning to the far edges. Elements positioned in window pixels by the renderer (such as the virtual mirror frame) use `fixed` window positioning rather than the HUD layer.
- Labels use `lc-hud-lbl` (9 px mono) and values use `lc-data`. The gear sits in a volt display-italic tile (the Phone HUD renders it in volt type directly over the scene with no glass). Every layout shares the standard badges (§6) for flags, compounds, positions, penalties, deltas, and class tags.
- The player's own row in any table uses a volt fill with void ink.
- Always render tyre compounds with `CompoundGlyph` or `CompoundBadge`, never a hand-drawn letter in a ring.
- Layouts (`src/lib/settings/hud-layouts.ts`): Blade (default), Trackside, Pit wall, Endurance, Racing line, Telemetry, Minimal, GT-like, F1-like, followed by credited third-party layouts. Each built-in full-screen layout exports `HudStyleOptions` (clearances and which shared pieces it renders itself) alongside its component.
- Every corner group passes through `anchor(scale, origin)`, which handles HUD sizing and layout-editor repositioning. Because `anchor` owns the element's inline `transform`, apply centring or slants via `translate` or an inner wrapper.
- `/kit/hud` (development only) draws any layout over a fixed race still frame: `?style=<id>&scenario=race|practice|gt3|lights`, plus `edit=1` (layout editor), `parts=shrunk|grown|moved`, `size=0.75..1.5`, `extras=1`, and `map=local`; `?previews=1` renders picker thumbnails. On a free-roam map (`track=carla_town13_slice`) it shows the street map, with the car at `at=street|junction|<x,z,degrees>` or going round at `drive=<km/h>`; `marks=0` takes the marks off. Adding `touch=1` overlays touch controls with every driving button a car can expose (`car=plain`, `gearbox=auto`, and `lamps=0` omit specific buttons; `touchLayout=buttons`, `tilt=1`) at `tsize=0.7..1.5`, `tinset=0..1`, and `tlift=0..1`; `tparts=moved|<json>` places them as the layout editor does, and `edit=1` frames them in the editor too.
- The layout editor frames touch control clusters alongside HUD panels: placements (`src/lib/settings/touch-parts.ts`, stored per orientation on the device) pass through `placeTouchParts` in `touch-layout.ts`, keeping each cluster inside the safe frame even at the widest button row a car can show. Parts hidden by default (`HUD_PARTS_HIDDEN_BY_DEFAULT`, such as the Phone HUD's tyres) save `hidden: false` once shown.
- Semantic colours use semantic tokens (§2) and follow the active colour-blind palette in both CSS and canvas. Speeds, temperatures, pressures, distances, and heights format through `src/lib/settings/units.ts`.
- Apply `.hud-text-shadow` to scene-overlaid text only when it is not backed by glass.

## 9. Screen size

- Menus and HUD target a 1080p-class window. `--lc-ui-zoom` (`globals.css`) scales them up on larger displays: 1.25 from 2200 × 1300, 1.5 from 2700 × 1600, and 2 from 3400 × 1900 (both sides must clear a step, so 21:9 and 32:9 screens scale by height). Menu and overlay roots apply it via CSS `zoom` (`.lc-ui-zoom`); the HUD multiplies corner-group scale by `useUiZoom()`.
- Inside a zoomed root, `vw` and `vh` resolve before zoom: wrap them in `clamp()` or `min()` with a px cap. Divide any window-pixel coordinate by the zoom factor before applying it to a zoomed element.
- Short screens (`short:`, under 512 px tall, such as landscape phones) drop secondary chrome before the primary action leaves the screen. Touch screens hide key prompts until a controller connects.
- Phones (`phone:`, under 640 px wide or 512 px tall in either orientation) use compact mobile proportions: menu rows 46 px (primary action 52–58 px), display row labels 16–18 px, details 11–12 px, headings 22–24 px, primary buttons 44 px. Setup cards collapse to horizontal rows (icon beside title), and landscape phones place title-screen setup beside actions so everything fits on one screen. The Phone HUD tightens typography and narrows the steer pad, while keeping labels at least 9 px and touch targets at least 44 px.
- Below `lg`, an open panel takes the full screen and hides the rail (avoiding thirteen stacked rows above the panel); Close and Ⓑ / Esc return directly to the title screen.
- Landscape touch screens (`pointer-coarse:short:`, using `src/lib/touch-ui.ts` in components) keep the pause menu and Settings on a single screen: the pause rail sits beside its panel, and Settings shows categories as an icon column (`NavList iconRail`) next to the tabs and pane, with independent scrolling so Resume, Close, and tabs stay visible. Because this layout gates on coarse pointer rather than viewport size alone, desktop windows keep their layout at any size. On touch devices, the system Back gesture closes the topmost layer (pause menu, Settings, or a title-screen panel) via `src/lib/back-gesture.ts` instead of leaving the page.
- On phones, segmented rows tighten (13 px text, 8 px padding) and wrap long labels rather than clipping; content browsers keep Search visible and fold filters and sort behind a single Filters button showing the active filter count; content cards render as two- or three-column picture tiles with full wrapped names (capped to two lines elsewhere, with the full name on hover). Nothing may widen the page past the screen.
- Safe areas: the page draws behind notches, Dynamic Islands, and home indicators (`viewportFit: "cover"`), so no text or control may sit inside `env(safe-area-inset-*)`. Only the 3D scene, glows, and letterbox bars extend to the physical edge.
  - The HUD layer and touch pads each live inside a `.lc-safe-frame` (`globals.css`), so anchored groups clear insets with plain offsets; never add `env()` inside them. Touch pad sizes and positions come from `src/lib/input/touch-layout.ts`, keeping them clear of each other and the Phone HUD across every Size, Distance from edge, and Height setting; clusters moved in the layout editor stay where placed inside the safe frame.
  - Every other fixed root applies safe-area insets directly: menu roots pad with `max(<padding>, env(safe-area-inset-<side>))` on every side and breakpoint, while toasts and portalled panels offset with `calc(env(safe-area-inset-<side>, 0px) + <gap>)`.
  - Centre bottom pills between `left` / `right` of `max(1rem, env(…))` using `mx-auto`, never `left-1/2` with a `100vw` width, because left and right insets need not be equal.
  - Scrolling content may pass beneath the top and bottom insets, provided it clears them at both ends of the scroll.

## 10. Motion

Durations come from one scale (`--transition-duration-lc-*`, written `duration-lc-base`, or `DURATION` and `DURATION_MS` in `styles.ts`):

| Token | Duration | Use |
|---|---|---|
| `instant` | 100 ms | A state that must feel immediate, such as a press |
| `fast` | 150 ms | Focus, hover, and value changes on a control (`MOTION`), popovers (`lc-pop-in`) |
| `base` | 200 ms | Parts that change shape or reveal (switches, meters, disclosures), panel entrances, toasts |
| `slow` | 300 ms | Larger moves across a screen |
| `scene` | 400 ms | Whole-screen changes and short entrance sequences |

Curves (`EASE` in `styles.ts`):

- Enter, `ease-lc`: `cubic-bezier(0.2, 0.8, 0.2, 1)`, the house curve for anything arriving or changing.
- Exit, `ease-lc-exit`: `cubic-bezier(0.4, 0, 1, 1)`, for anything leaving; it starts slowly and then gets out of the way.
- Spring, `ease-lc-spring`: a `linear()` spring that overshoots by about 3% and settles. Browsers without `linear()` get `cubic-bezier(0.3, 1.3, 0.5, 1)`.

Rules:

- Animate `transform` and `opacity`, never `width` or `height`.
- A keyboard or pad cursor move is never animated: `MOTION` turns transitions off under keyboard and pad, so the cursor lands at once.
- Panel entrances: `lc-panel-in` (`base`, 10 px slide).
- Status loops (`lc-ping`, `lc-breathe`, `lc-alert`, `lc-listen`) are reserved for live states and keep their own timing. So do choreographed sequences (the pre-race show, the podium, a broadcast's cards), which are timed to the camera rather than to the scale.
- `prefers-reduced-motion` turns off all loops and entrance animations. On iOS, menu screens take no entrance animations or transitions at all.

Layers (§6) move by these, as transitions on `data-state` with `@starting-style` entrances, so a part reopened halfway out turns back from where it is:

| Part | Class | Enter | Exit |
|---|---|---|---|
| Scrim | `lc-motion-fade` | fade, `base`, enter curve | fade, `fast`, exit curve |
| Dialog sheet | `lc-motion-dialog` | rise 8 px from 98 %, `base` | fall 4 px to 99 %, `fast`, exit curve |
| Popover | `lc-motion-pop` | grow from 96 % out of its anchor, `fast` | fade, `instant`, exit curve |
| Tooltip | `lc-motion-tip` | fade and 2 px off the control, `instant` | none: it goes at once |
| Screen change | `lc-st-layer` | slide 8 px in and fade, `base` | fade and 4 px out, `instant` |
| Staggered children | `stagger` | each `fast`, a quarter of `instant` (25 ms) after the one before, capped at the fifth | with their screen |

- A part leaves quicker than it came, and whatever it did (focus, keys, the screen below) is handed back the moment it starts leaving: the exit is only drawing.
- A screen change takes 250 ms at most with stagger, 200 ms without. The child holding the focus shows at once.
- Two dials carry the device rules: `--lc-motion-travel` is 0 under reduced motion, so layers fade without sliding or scaling and nothing staggers; `--lc-motion-time` is 0 on iOS and iPadOS, so layers simply appear and go, and screen changes swap. `<html data-motion="reduce" | "off">` forces either one (the `/kit` switch). The script reads the same (`motionMode()` in `motion.ts`) and unmounts at once when there is no exit to wait for.
- Layers move on their own surface, never on a box holding a scrim: an opacity held on an ancestor stops the scrim's blur from reaching the scene.

Controls (the kit polish pass):

| What | How |
|---|---|
| Tint, edge, halo of a control | `MOTION` (`.lc-ctl`): `fast`, enter curve; off under keyboard and pad |
| Press | a detent in at `instant` (2.5 % on a button, 3.5 % on the main action, 6 % on an icon button, 1.2 % on a tile or hero, 1.5 % on a pill), let go on the spring at `base` |
| Chosen marker | glides on the spring at `base` (its size on the enter curve) for a click or a change from outside; lands at once for a key or pad move, under reduced motion and on iOS; placed again without a glide when anything resizes or the page turns right to left; measured in the group's own px with fractions, so it sits exactly at any interface size; a group drawn after mount (once its data has come) or replaced is watched from when it appears (`useSlidingIndicator`) |
| Switch knob | travels on the spring; stretches 25 % toward its way while held |
| Slider thumb | grows 15 % while held; the value rides above it while dragged |
| Rolling digits | each changed character rolls in 0.7 line, `fast`, up when the value rose (`.lc-roll-in`); a change sooner than `fast` after the last (a held stepper, a dragged slider) just shows |
| Counting number | counts to the new value over `slow` (`scene` for a results total), easing out; nothing runs while it stands. Its first paint, the server's too, is the value itself: a count from `from` runs only on a client mount with full motion |
| Meter fill | `slow`, enter curve, never the spring: a reading must not overshoot |
| Arrivals | `.lc-arrive` (4 px and a fade, `base`) for a status message; `.lc-pop-spring` for a mark a choice makes (a check, the changed dot, a medal earned), never on a screen that opens with it. The arrivals' move is added to the element's own `translate` (`animation-composition: add`, the fade a separate animation), so `.lc-arrive` on an element with `translate-x-6` or `-translate-y-1/2` holds it all through |
| Arriving from an edge | `.lc-arrive-top`, `-bottom`, `-start`, `-end`: 10 px in from that side and a fade, `base`, as a panel entrance (`--lc-arrive-distance` sets the travel). Start and end follow the writing direction: the build turns `:dir(rtl)` into the right-to-left languages, so a subtree turns with its `lang`, as the rest of the kit's motion does |
| A whole screen fading | `.lc-fade-scene`: a transition of opacity (and scale, for a push through it) at `scene`; the caller sets `opacity-0` (and `ease-lc-exit` for a screen going), or puts it on a Presence part (`data-state`). The loading screen giving way to the session |
| A list mounting | `.lc-stagger`: each entry rises 6 px and fades at `base`, 25 ms after the one before, capped at the seventh; the entry holding the focus shows at once. `Stagger once` (or `data-settled` on a list using the class) plays it on mount only, so an entry a filter brings back is simply there |
| Skeleton | `.lc-sheen`: a faint band crossing on transform, 1.6 s; still under reduced motion, on iOS, and where the caller stills the block (`animate-none`) |
| Disclosure | the layout snaps open (no height animation) and the revealed rows stagger in |

All of them run on the two dials, so reduced motion keeps the fades and drops the travel, and iOS shows the end state at once. Their classes sit in the components layer, so a caller's utility (`absolute`, a size, `animate-none`) always wins over them.

## 11. Notifications and prompts

Every message the game gives the player outside a dialog goes through one store and one renderer (`notifications.ts`, `NotificationCentre.tsx`; all of it on `/kit`, Notifications). A screen never hand-builds a toast, a pill or a once-only prompt, and never finds its own spot on the screen for one.

### Which one

| The player needs to | Use | Example |
|---|---|---|
| Know something happened; nothing to decide | Status toast: `notify({ title })`, top slot | Camera view changed, setup saved, connection slow |
| Know, and may act on it but need not | Toast with one or two actions | Graphics reduced to hold frame rate: Cap to 30 fps |
| Take or leave an offer, or learn a control, once | Prompt: `notify({ slot: "bottom" })`, drawn as a `PromptPill` | Pair your DualSense; hold C to move the seat |
| Choose before going on, or confirm something that destroys or restarts | `ConfirmDialog`; `HoldToConfirm` where the choice sits on the screen itself and a dialog would be one step too many | Reset all settings, leave the race |
| Act before anything else works | A dialog (`alertdialog`), never a notification | The graphics context was lost |
| See the state of one part of the screen | Inline status by that part: `disabledReason`, `EmptyState`, `ProgressBar` beside its item | A row that cannot change, a circuit downloading in its tile |
| Wait | The loading screen, which sets `covered` so nothing times out under it | Preparing the car |

### Content and tone

- The title is one plain line, first person where the game speaks ("I lowered shadows and reflections"). An optional detail adds a second, quieter line. No heading over a toast, no eyebrow, no exclamation.
- Tone is an icon and a hairline from the semantic tokens, which follow the colour-blind palettes; never a filled block and never colour alone. `danger`: something was lost or broke (the lobby closed, a save failed). `caution`: something works less well (connection slow, a wheel with no forces). `success`: something the player asked for is done. `info`: news. `neutral`: a state the player changed (camera, drive mode).
- At most two actions, each a verb ("Cap to 30 fps", "Not now"); the first is the suggestion. A prompt gets Not now by itself. An action dismisses its message unless `keepOpen`.
- Progress is a value from 0 to 1, or `"indeterminate"` while there is no measure yet. Notify again with the same `id`, or call `update(id, …)`, to move it: the bar eases to each new value, never runs back, and creeps on slowly between updates so it never looks stuck. A screen reader hears a message again when its title changes, never on a progress or detail tick.

### Timing

- By tone: success 3 s, info and neutral 4 s, caution 6 s, danger 8 s. Long words add reading time (1.5 s plus 65 ms a character, 12 s at most). A message with an action stays at least 8 s. A prompt stays until it is answered, and `duration: null` makes any message stay until dismissed.
- A timer runs only while its message shows and can be read: it holds while the pointer is on the stack or the cursor is in it, while the page is hidden, while the centre is `covered` (a loading screen over it), and until something draws its slot (a centre, a `NotificationSlot`, a `ToastRegion`). Nothing is spent unseen: a message fired before any of these mounts, or from a background tab, waits with its whole time, and a `once` marked on showing is marked only once it has been in view. A timer that starts again has at least 1.2 s left, so nothing vanishes the moment the pointer leaves.
- A timed toast draws a thin line along its foot that shrinks with its time and stops while held. It is not drawn under reduced motion or on iOS.
- Nothing runs while nothing shows: one timeout serves the soonest deadline, and the store listens for the page's visibility only while it holds a message.

### Priority and stacking

- Top slot: three at most, the newest in front. The older ones fold behind it, each a step narrower with its words faded, and open out into a list under the pointer, the cursor or a tap. A fourth waits until the oldest timed one has been seen for 1.5 s, then takes its place; never while the stack is held, so nothing moves under the pointer.
- Bottom slot: one prompt at a time. The rest queue: urgent first, then one an urgent prompt displaced, then the oldest.
- `urgent` takes a place at once: it retires the oldest toast, or sends the current prompt back to the front of the queue. Keep it for what the player must know now. It is read out assertively; everything else politely.
- `low` never displaces anything and is dropped after 10 s in the queue (`ttl` sets any message's limit).
- Repeats: `key` makes a second firing refresh the one already up or waiting and count it (×2) instead of stacking; it takes what changed, so a repeat at `urgent` moves a waiting one up the queue. `cooldownMs` drops a firing that comes within that long of the last one going (a low frame rate reported every few seconds), however long the cooldown. `id` updates in place, priority, slot and limits included.
- Shown once: `once: "key"` remembers on this device that the player has answered it (`when: "shown"`: once it has been in view) and returns `null` from `notify` from then on. The key also dedupes, so an effect that runs twice queues one prompt, and a queued copy whose key gets answered meanwhile is dropped. Where storage is unavailable (private browsing) it holds for the session. `onceSeen`, `markOnceSeen` and `clearOnceSeen` read and write the same record for a screen that decides earlier or offers "Show tips again".

### Driving

The game sets `<NotificationCentre quiet>` while on track. Then only the top slot shows, two at most (entering it trims a fuller stack at once: a timed message already read goes, the rest wait), compact on the HUD's glass with no buttons and no time line, high on the screen and clear of the racing line. A message with actions, and any prompt, waits until the drive pauses or ends. `driving: true` lets one show meanwhile, compact and without its actions (a hint that points to the pause menu). Low-priority messages are dropped. By default a top-slot message with no actions that is not low priority may show while driving. A quiet card keeps its one-line pill (36 px) for a short title; a longer title wraps to two lines at most, and a `detail` shows as one more line, quieter, cut at the card's width. With either second line the pill takes the tile's corners.

### Reaching a message

- A message never takes the focus.
- Alt + N moves the cursor to the newest message with a choice, on its first action. The key is drawn on the message as a cap. It does nothing while the player types in a field, while a dialog or another layer is open, or while menu navigation is suspended. Driving keys are unmodified letters and menus ignore keys held with Alt, so Alt + N collides with neither.
- The pad's View button does the same only where the host says its menus own the pad (`padJump`, off by default), and then its glyph is drawn beside the cap. The game binds View to restart while driving, so the host turns it on while paused or in a menu and never on track. It acts on the press, never on a View already held.
- Inside a message, left and right move between its actions, and up and down between messages. An arrow past the last one gives the cursor back to the control it came from. Esc, Backspace or B dismisses the message and gives the focus back the same way; Esc is taken as a layer, ahead of the pause key. Enter or A presses. An action that throws still dismisses its message.
- The pointer opens the stack and holds its timers; a tap does the same on a touch screen. A swipe sideways (either way, so right to left needs nothing) dismisses a message, by distance or by speed; a short drag springs back. A top-slot toast also goes with a swipe toward the screen's edge, so a finger on it is wholly its own; a prompt and a screen's own slot swipe only sideways, so the page under them still scrolls. A message that cannot be swiped (driving, a `ToastRegion` given a copied list) leaves every gesture to the page. A mouse drag ends when its button is up, even released outside the window.

### Over a screen

The slots rest on the `toast` (top) and `prompt` (bottom) tiers, under the title and pause menus (`shell`) and Settings (`menu`). A message drawn under a screen is not seen, so the host tells the centre the tier of the screen open now: `<NotificationCentre over="menu">` while Settings is up, `"shell"` for the title or pause menu. Both slots then sit one step over it (`max(own tier, over + 1)`), and always under the dialogs on `notice`, whose scrim does not hold timers: a dialog is brief and answered. With `over` set, a modal dialog drawn outside the kit at or under that tier (Settings and the career screen call themselves `aria-modal` dialogs on `menu`) is taken for that screen, not for a dialog over the messages: Alt + N and the pad's View still jump to a message, and Esc in a message dismisses it rather than closing the screen, whichever came first in the page. A dialog above the tier (on `notice`: AccountDialog, the GPU notice, the kit's own) still holds the page, and with no `over` every such dialog does, as before (`foreignModals(screensAt)` and `isTopLayer(token, el, screensAt)` in layers.ts). A screen that has its own place for messages (Settings' sticky foot) mounts a `NotificationSlot` and sends its messages there instead. The loading screen sets `covered`. Either way a message is never drawn where the player cannot see it while its time runs. On `/kit`, Over an open screen shows it with a stand-in menu.

There is one `NotificationCentre` per store. A second one mounted on the same store draws nothing and says nothing (with a warning in development), so a message is never shown or read out twice. `quiet` and `covered` are claims: each centre or caller sets its own, and the store is quiet while any claim stands, so one unmounting never clears another's.

### Motion

| Part | Enter | Exit |
|---|---|---|
| Message | 12 px from its slot's edge and a fade, `base`, enter curve, from 98 % | 60 % of that way back and a fade, `fast`, exit curve |
| Swiped message | follows the finger, fading | carries on its way, `fast` |
| Stack reflow | `base`, on translate and scale only, never layout | |
| Folded message's words | fade in after `instant` as the stack opens | fade at once as it folds |

Under reduced motion messages only fade; on iOS and with `data-motion="off"` they appear and go at once. The exit is drawing only: the message leaves the store, the live region and the focus order the moment it is dismissed, and unmounts on a timer.

### Pieces

| Piece | What it is |
|---|---|
| `notify(input)`, `notifications` | The default store: `notify`, `update(id, patch)`, `dismiss(id)`, `dismissAll(slot?)`, `hold(slot)`, `setQuiet`, `setCovered`, `configureSlot`, `get`, `subscribe`, `reset`. Plain functions, so the drive session can call them without React. `createNotificationStore()` makes a private one |
| `<NotificationCentre>` | Mounted once per store by the game's root: portals the top and bottom slots into the UI frame (the centre screen of three), safe-area aware, on the `toast` and `prompt` tiers. Takes `quiet`, `covered`, `over`, `tiers`, `topOffset`, `bottomOffset`, `shortcut`, `padJump` |
| `<NotificationSlot slot>` | A slot drawn inside a host's own container (Settings' sticky foot): no portal, the host's zoom. `max` sets how many show; it is undone on unmount. `label` names its region ("Messages on this screen"). Its box is `relative` unless `position` says otherwise: `position="absolute"` (or `fixed`, `sticky`) with the placing classes in `className` (`inset-x-0 bottom-3`), or `position={null}` for a `className` that positions it alone. `cx` joins classes without merging, so a position class in `className` alone would fight the default |
| `PromptPill` | The bottom slot's card, also usable on its own: icon, message, `detail` (a quieter line under the message; the centre passes a prompt's `detail`), `hint` (`{ keys, pad, label }`, a key cap or pad glyph for the input in use), primary action and Not now. A pill while it fits on one line, a tile's radius once its actions wrap or it has a detail. Without a detail it is drawn exactly as before (52 px, 36 px `compact`) |
| `HoldToConfirm` | A button confirmed by holding it (pointer, touch, Enter or Space, pad A) for `holdMs` (1.2 s): a fill or a ring grows over the hold and drains back if let go. A tap arms it and a second press within 4 s confirms, so it never needs a hold. It plays its own sound (§12: `holdProgress` at each quarter, `holdDone` as it confirms); `onFeedback` is the hook for a rumble |
| `ProgressBar`, `ProgressRing` | Determinate or indeterminate, transform only, eased toward the target, never backwards; between updates it creeps at most 8 % past the real value. Named by `label` or by `labelledBy` (a message's bar is named by its title). The bar's `pulse` (opt-in) is its sign of life where nothing else moves: under reduced motion and on iOS the creep and the band's sweep are still, and a busy main thread draws nothing, so its leading edge glows and dims (2.4 s each way; it sits just ahead of the fill, so it shows at 0 % too) and a still band breathes. Opacity only, on the compositor, whatever the motion setting: take it for a loading screen |
| `Toast`, `ToastRegion`, `useToasts` | Unchanged props, now drawn by the same stack: existing callers gain the motion, the fold and the timer holds. Three show at once and a fourth waits until the oldest has been seen for 1.5 s (before, the oldest went at once). Timers run only while the screen with `useToasts` is mounted, and stop with it. Pass `toasts` to `ToastRegion` as it is: a copied or filtered list still draws, but cannot hold the timers under the pointer |

### Moving the existing notices

None of these move in this pass; this is how each maps when its screen is next touched.

| Today | Becomes | Note |
|---|---|---|
| `CameraToast`, `DriveModeToast` (HUD) | `notify({ id: "camera", tone: "neutral", duration })` with today's duration, same for `"drive-mode"` | The id updates in place on each switch. The free camera's key hint goes in `detail` |
| `NowPlayingToast` | Top toast with `priority: "low"` | Gap: it searches the screen for a spot that covers no control. The centre has one place per slot |
| `QualityNotice` | Top toast, `key: "quality"`, `cooldownMs: 60000`, caution | Ends the repeating low frame rate note. It has no action today; one such as Cap to 30 fps would wait for the pause, since nothing is pressed while driving |
| `FinalLapNotice` | Stays a HUD cue | It is race information on the skin's banner, timed to the leader, not a message |
| `TripleScreenPrompt`, `DualSensePairPrompt`, `FfbBrowserNotice` | Prompt: `slot: "bottom"`, `once` with the same localStorage key | One prompt at a time instead of four in one spot. Gap: they hide over a title panel (`in-data-[title-panel]:hidden`); the centre needs a way to hold the bottom slot there |
| `FfbPairPrompt` | On the title: prompt with Connect. While driving: a top toast with `driving: true` that points to the pause menu | Its driving notice has its own fixed spot on the results tier today |
| `SeatPrompt`, `StallPrompt` | Prompt with `hint` (the seat key or pad button), `once`, `driving: true` | Gap: both show while driving today with a button. While quiet the centre holds actions back, so the note shows without its button until the pause, or waits for it |
| `GpuLostNotice` | Stays a dialog | Nothing works until the player chooses |
| `BrowserAdviceNotice` | Prompt, `once` per device, with its one button | Gap: it is drawn over the loading screen too; the centre would need `tiers.bottom` above loading |
| The simulator's GPU toasts (`ToastRegion`) | Already on the stack through `useToasts` | Motion, fold and holds come with no change at the call site. It has two notices, so the wait for a fourth never applies |
| The sound-on-first-input hint | Prompt, `priority: "low"`, dismissed by the first input | |
| The preparing cover | Stays a cover; passes `covered` to the centre | |
| `mpCarNotice` (multiplayer car swap) | Top toast, caution, `key: "mp-car"` | Drops its hand-written `lc-toast-in` and fixed position |
| Settings' sticky region | `<NotificationSlot slot="settings">` in place of the map over `toasts` | Today it maps `useToasts(2600)` into standalone `Toast`s: they gain the entrance but no exit and no fold. It dismisses its notice before showing the next, so one shows at a time and the wait for a fourth never applies; its timers run only while Settings is mounted, as before |
| `TrackGate`'s error and start lines | Top toasts while the gate shows (danger for the error) | Its `BrowserAdviceNotice` placement next to them goes with it |

Other gaps: the game's root has to pass `over` as its screens open and close (see Over a screen), and `padJump` while its menus own the pad. Skins (the HUD's banner styles) have no notification look yet, so a message while driving uses the HUD glass in every layout.

## 12. Sound

The menus have an interface sound (`src/lib/audio/ui-sound.ts`), off until the player turns it on in Settings > Audio. The aim is a calm, premium sound, like a showroom at night: soft felted or glassy taps and short phrases with a little air and a smooth tail, recorded-sounding rather than electronic. No arcade bleeps, whooshes or bass drops, nothing sharp, and no sound copied or imitated from another game.

Three of its four sets are short files rendered with [Earshot](https://github.com/Leonxlnx/earshot) from designs learned from CC0 and public-domain recordings; the fourth, Synth, is made in the browser with Web Audio and has no files. Two earlier synthesised versions were rejected by ear, the first as "too corporate" (pure sine and FM pings two octaves up, 60 to 110 ms, no room) and the second as "too AI like" (instruments modelled in code, in a generated room). Synth is the second one, kept as the fallback.

### Cues

| Cue | Plays when | Read from |
|---|---|---|
| `move` | The cursor moves to another control | Focus moved under the arrows, Tab or a pad (`html[data-input="pad"]`); quieter when it follows the mouse (`focusOnHover`) |
| `confirm` | A button, link, option or menu item is pressed | A click (Enter, Space and pad A click too) |
| `back` | Esc, Backspace or B steps back a level | Esc or Backspace that moved the focus or closed a list; on a pad, the screen under the cursor going away |
| `refuse` | A press on something that cannot be used now | A click on `aria-disabled` or `aria-busy`; a press on a disabled control (a stepper at its end) |
| `toggleOn`, `toggleOff` | A switch or check box changes | `aria-checked` on `role="switch"` or `checkbox`; a native check box's click |
| `tab` | Another tab or category is chosen | `aria-selected` becoming true on `role="tab"` |
| `tick` | A slider or stepper moves a notch; its pitch climbs with the value | `aria-valuetext` on a range input or `role="slider"`; `input` on a plain range |
| `open`, `close` | A dialog opens or closes | The layer stack (`onLayerChange` in `layers.ts`); a dialog closed by a button inside it plays that button's cue instead. A card that says `aria-modal="false"` (Overlay's `modal={false}`) plays neither: closed by a key or a press, it plays `back` |
| `notify` | A toast comes in | A message showing for the first time in a notification stack (the centre's two places, a `NotificationSlot`, a `ToastRegion`): its `NotificationAnnouncer` calls `queueUiSound("notify")`, once per message and never while the centre is quiet. A toast on its own (outside a stack): its entrance animation (`lc-toast-in`) |
| `start` | The screen's main action: Drive on the title, Start race | A click on `data-sound="start"` (`<HeroAction sound="start">` for Drive; the race panels' Start race buttons). Resume in the pause menu is a plain `confirm` |
| `holdProgress`, `holdDone` | A hold-to-confirm press fills a step (rising), then completes | `HoldToConfirm` queues them itself (`queueUiSound`): a step at each quarter of the hold, climbing the set's four notes (step n of four at `value` n / 3), the steps still to come cleared when the hold is let go, drains or ends; then `holdDone` as it confirms, which outranks what the confirmation brings about (a dialog closing). Its button is `data-sound="none"`, so its press plays no `confirm` (and the cursor landing on it no `move`) |

State changes only sound when the player brought them about (an input in the last 1.5 s, a held pointer, or a pad): a timer or the page changing a value stays silent.

### Loudness

Loudness is judged as heard, not by peak: the most a 400 ms window reaches after K-weighting (momentary loudness, as in broadcast metering). Every set sits on the same ladder, so switching sets does not change the loudness. Measured through the engine at full interface volume (LUFS):

| Cue | Felt piano | Desk | Marimba | Synth |
|---|---|---|---|---|
| `move` | -40.5 | -40.3 | -39.9 | -39 |
| `tick` | -37.4 | -38.2 | -37.1 | -36 |
| `holdProgress` | -36.1 | -37.6 | -36.3 | -35 |
| `toggleOn`, `toggleOff` | -34.1, -35.0 | -33.9, -36.6 | -33.9, -35.1 | -33, -33.5 |
| `tab` | -32.7 | -34.3 | -32.7 | -32 |
| `refuse` | -32.8 | -32.2 | -32.5 | -31.5 |
| `open`, `close` | -30.2, -30.9 | -31.5, -31.6 | -30.2, -30.6 | -29.5, -30 |
| `back`, `notify` | -30.4, -29.7 | -31.8, -30.4 | -30.0, -29.2 | -29, -29 |
| `confirm` | -28.1 | -30.0 | -27.8 | -27.5 |
| `holdDone` | -26.2 | -26.0 | -26.1 | -25 |
| `start` | -23.7 | -24.3 | -23.2 | -22.5 |

The files are levelled 6 dB above this (by the same measure, in the script that makes them) and played 6 dB down, which keeps a sharp take clear of full scale. No cue peaks above -8 dBFS at full interface volume. The interface volume defaults to 60 % and sits under the game's master volume and mute. A run of quick repeats (a held arrow, a dragged slider) sinks by up to 4 dB, a move that follows the mouse is 6 dB quieter, and each play of a file is up to 1 dB and a few cents off (12 for a tap, 5 for a phrase).

Rate limits keep a held key pleasant: a move at most every 80 ms (a pad's 110 ms repeat plays every step; a key's 30 ms repeat plays about every third), a tick every 35 ms, two of one cue ringing at once and ten in all; past that the oldest fades out in a few ms. A new move, tick or hold step cuts the tail of the one before over some 30 to 45 ms. A cue that arrives within 80 ms of a stronger one gives way to it.

Lengths, measured: a tap (`move`, `tick`, `holdProgress`) is heard for 35 to 95 ms (to 20 dB down) and gone by 180 ms; the taps are damped in the files (full for 45 to 50 ms, then falling with a 20 to 25 ms time constant), so 20 moves at a pad's repeat stay 20 taps, the level dipping 17 to 28 dB between them. Phrases (`confirm`, `back`, `open`, `close`, `notify`, `start`, `holdDone`) end within 0.9 s, tail included.

### Sets

The setting holds one of four sets; the cue names are the same in each.

- **Felt piano** (the default). A real upright piano played softly, learned note by note from public-domain recordings, in E major in a small studio room. Earshot's tonal figures on it: the cursor and the ticks are single soft notes on E5, confirm a rising fifth, back a falling pair, start a triad. The warmest and closest to the brief.
- **Desk**. Real hand actions learned from recordings, with no notes: a fingertip on wood for the cursor, a trackpad's click for the ticks, rocker switches for the switches, a key going down for confirm, a page turning for back, a drawer for open and close, a knock for a toast, a heavy switch thrown for start. The most tactile, and the brightest (its switches and its done click have their energy at 3 to 7 kHz, softened by a gentle low-pass).
- **Marimba**. A real marimba played softly with soft mallets, the same figures as the piano in the same key: woody, round and short.
- **Synth**. The fallback, made in the browser with no files: soft glass bells over a warm sine body in E maj9, with a breath on each attack and a deep generated room.

`tick` and `holdProgress` follow their value by playback rate: the Felt piano's and the Marimba's along C#, D#, E, F#, G# (7 semitones; the hold climbs C#, E, F#, G#), the Desk's 2 semitones either way. Every take of the two tonal sets measures on E major.

The files are under `public/audio/ui/<set>/`: each cue as Ogg Opus (Chrome, Firefox, Safari 18.4 on) and MP3 (older Safari), four takes of `move` and `tick` that play in random order, never the same twice running, and a `manifest.json` with each take's Earshot design, request, length and loudness. One set is 33 to 60 KB of Opus (the format a browser fetches) or 68 to 100 KB of MP3. `scripts/audio/earshot_ui_sounds.py` holds every request and makes the sets again, bit-exact; `public/audio/ui/README.md` says where they come from. Synth is data in `ui-sound.ts` (`SHOWROOM`, on `SHOWROOM_GLASS`): notes in semitones from D4 with a time, a velocity and a length, noise swells, a level, a room send and, for the cursor, four variants.

The shared chain, for every set: the voices pass a gentle saturation, a high-pass at 25 Hz, a low-pass (about 12 kHz for the sample sets, 11 kHz for Desk, 7 kHz for Synth) and a soft limiter, with a send to a generated room (20 ms pre-delay, a dark tail of about 2 s). The sample sets bring their own small room from Earshot and send only a little to it.

### Settings

Settings > Audio has an Interface sound card: the switch (off by default), the set as four tiles with a line each, and the interface volume (60 %); the set and the volume wait on the switch. They are saved with the other audio settings (`audio.uiSound`, `uiSoundSet`, `uiSoundVolume` in the player's settings) and stay on the device in an account save. The game hands them to the sound as they change (`<UiSound audio={settings.audio} />`), and each row also tells it at once: turning it on plays its own `toggleOn`, and a set's tile press is heard in the set just chosen. The kit's Sound section reads and writes the same settings.

Before the card existed, the kit kept its choice under `bugesera.uiSound.v1` (development builds only). `loadPlayerSettings` carries it into a save that has no interface sound yet, before the game reads the save, and removes the old key only once that value is stored; a save with its own value keeps it (the old key then stays, unread), so the sound never comes on for a player who turned it off.

### The `data-sound` contract

- Mount `<UiSound />` once for a page. Controls need nothing else: the installer listens on the window and the document.
- `data-sound="<cue>"` on an element, or the closest ancestor that has one, makes its press play that cue. A screen's main action carries `data-sound="start"`.
- `data-sound="none"` silences the element, its children and whatever a press on it brings about in the same moment. Use it on a control that plays its own cue (an audition button, a hold-to-confirm button).
- One gesture plays one cue: the strongest of what it brought about, in the order start, refuse, open, close, back, toggle, tab, confirm, tick, move.
- Code calls `playUiSound(cue, { value, pan })` for what the page cannot show. `queueUiSound(cue, { value, el, explicit })` (from `useUiSound.ts`) does the same through the listener: it sounds only while the listener listens (never while driving) and is gathered with the cue of the press that brought it about; `explicit` makes it outrank that gesture's other cues, as a `data-sound` override does. `HoldToConfirm` sounds its steps and its confirmation this way.

### Never while driving

The game mounts the installer once, enabled in the menus only: `phase !== "driving" || settingsOpen || (paused && !replayUi.active)`, the condition under which the menus' scrim shows. On track nothing listens, so no cue can play under the car. The HUD keeps its own cues (`hud-cues.ts`).

The press that leaves the menus (Resume, Drive) is heard, and nothing after it: when the listening stops, a cue that press brought about and that is still waiting for its task plays at once, whichever React runs first, the press's own task or its effects; then nothing listens. Resume plays its `confirm`, short, as the car goes live.

### Cost

With the sound off, nothing is attached, fetched or made, and the engine is not even downloaded: the settings rows and the installer import only `ui-sound-control.ts` (the cue names, the settings, the calls), which brings `ui-sound.ts` (the sets and Web Audio) in with a dynamic import the first time the sound is on; a cue asked for meanwhile waits for it up to 1.2 s. Turned on, no AudioContext exists until a gesture; the chosen set's files (about 21 requests, 33 to 60 KB) are fetched and decoded then, and only that set's; another set replaces them, and a set still coming in stops its fetches when another is chosen or the sound goes off. A cue that comes while they load waits for them up to 1.2 s. A set none of whose files came (or decoded) has failed: silent, and not asked for again for 30 s; a cue whose own files alone failed is silent on its own. The context sleeps after 8 s of silence and is closed, with the decoded files, when the sound is switched off or the last installer unmounts. The handlers are passive; the only layout read is the focused control's place across the screen for a slight pan, cached for a second.

When it can start: a browser lets audio start only after a gesture it counts (a key, a click, a tap). The installer primes the sound on a key, a pointer press, a click and a touch's end, as WebKit counts the last two and may not count a press. A gamepad's buttons are no gesture to any browser, so a session played on a pad alone stays silent until one key, click or tap.

The service worker (`public/sw.js`) caches `.ogg`, `.mp3` and `.json` under `/audio/` the first time they are fetched; the offline shell does not precache them, so a set never heard online is silent offline.

### To do

- **Exact hooks**: pad B is inferred today (the screen under the cursor going away); `useFocusNav`'s back could call `playUiSound("back")`. A toast on its own is heard through its entrance animation, which reduced motion turns off (a stack's messages are not). A message is heard as it shows even under a loading screen (`covered`) or in a hidden tab.

## 13. Don't

- Square or small-radius cards for sheets, or flat opaque pages over the scene (the hard HUD plates in §5 are a HUD surface, not a sheet).
- Upright (non-italic) display headings, sans-serif labels, or proportional numbers.
- A second focus colour, or using volt for decoration or for selected states.
- Kickers or eyebrows (small label lines above a heading, card, or block). Headings speak for themselves; a panel about a single circuit names it on a line under the heading. (Field labels and table headers are not kickers.)
- Raw hex values, off-scale radii, hand-drawn chips, or duplicate controls for a setting that already has a home.
- Colour as the sole signal.
- Emoji, gradient washes, or coloured left-border cards.

## Appendix: reference notes

Patterns studied for this pass, taken as ideas only (no code, no dependency). What we kept, and where it came from:

- **One sliding highlight for a group** (Animate UI, Highlight and Tabs primitives, animate-ui.com/docs/primitives): one surface moves between items on a stiff spring (they use about 500 stiffness, 40 damping for the highlight, 300 / 30 for a tab indicator), retargets mid-move from where it is, copies the active item's look, and jumps under reduced motion. Kept: one marker, retarget from the drawn position, the active item's look. Changed: it marks the choice only, never the hover or the cursor, and never glides for a key or pad move.
- **Indicator geometry as variables** (Base UI Tabs, base-ui.com): the indicator is placed from the active tab's offsets (`--active-tab-left / top / width / height`) and carries the direction it moved in. Kept: a box in the group's own px, which holds under CSS zoom and right to left. Changed: measured from window rectangles divided by the group's zoom rather than from the rounded `offset*` values, so the marker sits on a fractional width exactly.
- **Press feedback** (Animate UI toggle group: pressed 0.97 on a 550 / 30 spring): kept as a short detent and a spring release, scaled to the part's size.
- **Switch** (Animate UI Switch: a 300 / 25 thumb spring; while pressed the thumb widens toward the track's middle with its far edge fixed; toggling mid-glide reverses): kept, as a 25 % stretch with the far edge as origin.
- **Slider states** (Base UI and React Aria Slider: `data-dragging`, a large step, an end-of-change callback): kept the dragging state (the value bubble shows only then) and the big step on Shift or a held key, which the slider had.
- **Counting and sliding numbers** (Animate UI CountingNumber, a soft spring that writes to the page directly and gives screen readers only the target; SlidingNumber, a wheel per digit): kept both ideas as `CountingNumber` (direct writes, target only for screen readers) and `RollingText` (only the changed characters move, by direction).
- **Progress** (Animate UI Progress: a spring with no overshoot, no animation on mount; Base UI Progress: `progressing`, `complete`, `indeterminate` states): kept no overshoot and no mount animation; added a lit leading edge.
- **Accordion** (Animate UI: height, opacity and blur at 350 ms): not taken. The height animation and the blur cost layout and paint; the disclosure snaps and its rows stagger in.
- **Leaderboards, medals, achievements, streaks** (Trophy, ui.trophy.so/docs/components: leaderboard rows with a signed rank change and a stronger edge on the current user, a podium with medal styles, milestones with a locked look and progress, streak badges and calendars): kept the rank change, the player's stronger line, locked as a slate silhouette with progress, and a streak's recent run. Trophy states no motion, so the motion here is ours.
- **Tooltip warm-up** (Animate UI: a second tooltip within 300 ms shows at once): already in our Tooltip.

Gaps: shadcn/ui and Sonner were not read; the Animate UI index listed no links, so its primitives were read page by page; no source covered list stagger, so `.lc-stagger` follows our own ScreenTransition stagger.
