# LibreCorsa design: "Racing Line"

This document defines the visual language across every LibreCorsa screen: site pages, title menu, Settings, pause menu, first-run setup, Garage, results, and the in-race HUD. Tokens and role classes live in `src/app/globals.css`, semantic colours in `src/app/palette.css`, and shared components in `src/components/ui/` (every component, size, and state is previewed on the development-only `/kit` page). `node scripts/site/check-ui.mjs` catches what typechecking cannot: raw hex values in classes, hand-typed glyphs used as icons, text below the minimum size, and off-scale border radii. When the code and this document disagree, fix one of them rather than introducing a third style.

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

Size floors: nothing below 11 px in menus or pages, and nothing below 9 px in the HUD. Because Geist has no true italic, never italicise Geist copy. Write copy in sentence case; display classes apply capitals rather than typing in uppercase. The wordmark's letters are outlined paths (`src/components/ui/logo/geometry.ts`), not a font.

## 4. Shape

| Token | Radius | Use |
|---|---|---|
| `rounded-lc-sheet` | 26 px | A sheet over the scene |
| `rounded-lc-card` | 20 px | A card inside a sheet |
| `rounded-lc-tile` | 16 px | Choice tiles, picture tiles, HUD panels |
| `rounded-lc-row` | 12 px | Setting rows, wells, text fields |
| `rounded-lc-nub` | 8 px | Badges, small tiles, and thumbnails inside a panel |
| `rounded-full` | pill | Buttons, segmented controls, tabs, selects, steppers, toasts, switches, key caps |

Standard heights: buttons 52 / 44 / 36 px (`lg` / `md` / `sm`), setting rows 52 px, tabs and segments 40 px (36 px small), badges 28 / 24 / 20 px (16 px in the HUD), key caps 22 px, switches 30 px. Every touch target must be at least 44 px regardless of its visual size.

Layers, lowest to highest (`--z-lc-*`): HUD, touch pads, toasts, overlays, menus, results, loading, notices.

## 5. Surfaces

- **Sheet** (`Sheet`, `.lc-glass`): `rgba(12,14,20,0.76)`, 1 px `white/9` border, `blur(20px)`, `shadow-lc-sheet`. Use one per screen region over the live scene.
- **Card** (`Card`): carbon at 82%, `white/9` border, no blur, no shadow. Holds content inside a sheet, headed by a plain title (`title=`), never a dot with tracked caps. Never nest a card inside a card; use a well for sub-groups.
- **Well** (`Well`): `lc-well` with an `lc-line` hairline, used for inputs, stat tiles, and readouts.
- **HUD plates** come in two families:
  - **Hard plates** (Blade, the default; Trackside, Pit wall, Endurance, Racing line): void at ~90%, no radius, no border, no blur, at most one 45° outer corner cut, and the logo's 12° slant on tags, tabs, and the gear tile. Readouts may sit directly on the scene with a text shadow or soft scrim where a plate would feel too heavy (Trackside).
  - **Glass plates** (Telemetry, Minimal, GT-like, F1-like): void at 84%, `white/10` border, `blur(8px)`, `shadow-lc-pop`.
- Use the `white/9`–`white/10` hairline directly over the scene, and `lc-line` inside a sheet.

## 6. Components (`src/components/ui/`)

One component per job: screens never draw bespoke buttons, chips, toggles, tabs, sliders, key caps, badges, or icons.

- **Chosen and cursor.** Selected values use chalk text on `lc-line` with a white hairline (pills, segments, tabs) or a 1.5 px white border with a check mark (tiles). The focus cursor uses a volt fill on pills and a volt border plus halo on tiles and rows, always taking precedence over the chosen state. A completed primary action ("Current car") renders as a neutral status with a check mark, not a dimmed volt button.
- **Button** / **IconButton**: `primary` (volt, one per view), `secondary`, `ghost`, `danger`. Places an optional key cap or pad glyph on the left; `loading` preserves width; `disabledReason` keeps a blocked action focusable and explains why. Passing `href` renders a link (`native` for files, mailto links, and the game entry).
- **SettingRow**: label and one-line hint on the left, single control on the right, with the focus cursor ringing the entire row. Modified rows show a dot and can be reset via pointer or Tab (clicking the reset button), or via Delete / pad X in Settings and the Garage (listed in the prompt bar while focused). `advanced` rows hide in Simple mode (`SettingsDetailProvider`).
- **Toggle**, **Slider**, **Stepper**, **Segmented** (2 to 5 short options), **Select** (longer lists), **OptionTile** (choices needing a description or preview image), **TextField** (label above; `multiline`). Use tiles or a select for expensive changes that should commit once.
- **Tabs** (LB / RB or Q / E at the ends; `wrap` for many tabs in a narrow pane), **NavList** (vertical category list), **Disclosure** (secondary detail whose title states what is inside or how many items are active).
- **MediaTile**: the standard image tile for cars, circuits, and liveries across both the site and the simulator.
- **Badge** family (`src/components/ui/badges/`): `FlagBadge`, `CompoundBadge`, `ClassTag`, `PositionBadge`, `PlayerTag`, `PenaltyBadge`, `QualityBadge`, `SessionBadge`, `DeltaBadge`, `StateBadge`, `SurfaceBadge`, `StatusDot`. Tones are semantic (`good`, `bad`, `best`, `warn`, `info`, `neutral`, `player`) and follow the active palette; fixed data colours pass through `{ color }`. Default variant is `soft`.
- **Icon** (`<Icon name>`): one glyph per concept, using Lucide where available and custom SVGs for racing concepts (`icons/custom/`). Never import `lucide-react` directly in screens, and never use Unicode glyphs or emoji as icons. Use `Trend` for gain and loss arrows.
- **Prompts** (`src/components/ui/prompts/`): `KeyCap` (drawn directional arrows), `PadGlyph` (monochrome Xbox, PlayStation, and generic sets; system buttons render as text), and `PromptBar` at the screen footer, displaying glyphs for the active input device with a reduced set on phones.
- **Meter** (8 px track; `stacked` for long names), **Skeleton**, **EmptyState** (one sentence plus the action that fills the list), **Toast** (`ToastRegion` mounted inside its owning menu root), **ConfirmDialog** (guards every destructive or session-restarting action, focusing the safe choice by default; its `info` tone explains instead, as in the Install app flow, with an info icon, the acknowledgement as the focused primary button, a ghost secondary choice, and `onDismiss` handling Esc, B, and backdrop clicks when the secondary choice does more than close).
- **Logo** (`LibreCorsaLogo`, `public/branding/`): generated from shared geometry via `npm run brand`. On light backgrounds, the wordmark is monochrome and the emblem carries the colour.

## 7. Focus and navigation

- One focus model across all inputs: mouse hover focuses elements (`focusOnHover`), arrows / D-pad move focus, and Enter / A activates. A control sliding under a resting pointer (such as a panel reflowing the rail) never steals focus; only deliberate pointer movement does.
- Entering a panel or zone resumes its previous focus; otherwise it starts on `data-nav-default` (the loaded circuit's card, the Garage's car, or the race setup's Circuit row), never a text field. Focusing a segmented row lands on its currently selected option.
- Menu / Start triggers the screen's primary action (Drive on the title screen, Start race on race setup).
- Returning from a full-screen sub-view (such as Controls or a circuit reload) restores the originating panel and focused entry.
- Up / down moves between rows; left / right changes the focused row's value immediately. In Settings and the Garage, Delete / X resets the focused row to its default (elsewhere they do nothing; Tab reaches any row's reset button everywhere). Y (keyboard and pad) triggers the screen's single secondary action (Simple / Advanced in Settings). A toggle must always show its effect: a Simple page hiding settings ends with a note and a Show advanced button, while a page with no hidden settings states that in a notice. Tab remains the browser's focus key.
- LB / RB (Q / E) switch tabs or categories. B / Esc steps back exactly one level, never more.
- Input-holding rows highlight the full row with a 2 px volt outline, 12 px radius, and 6% volt tint.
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
- `/kit/hud` (development only) draws any layout over a fixed race still frame: `?style=<id>&scenario=race|practice|gt3|lights`, plus `edit=1` (layout editor), `parts=shrunk|grown|moved`, `size=0.75..1.5`, `extras=1`, and `map=local`; `?previews=1` renders picker thumbnails. Adding `touch=1` overlays touch controls with every driving button a car can expose (`car=plain`, `gearbox=auto`, and `lamps=0` omit specific buttons; `touchLayout=buttons`, `tilt=1`) at `tsize=0.7..1.5`, `tinset=0..1`, and `tlift=0..1`; `tparts=moved|<json>` places them as the layout editor does, and `edit=1` frames them in the editor too.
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

- Focus, hover, and value changes: 200 ms `ease-lc` (`cubic-bezier(0.2, 0.8, 0.2, 1)`). Animate `transform` and `opacity`, never `width` or `height`.
- Panel entrances: `lc-panel-in` (180 ms, 10 px slide).
- Status loops (`lc-ping`, `lc-breathe`, `lc-alert`, `lc-listen`) are reserved for live states.
- `prefers-reduced-motion` turns off all loops and entrance animations.

## 11. Don't

- Square or small-radius cards for sheets, or flat opaque pages over the scene (the hard HUD plates in §5 are a HUD surface, not a sheet).
- Upright (non-italic) display headings, sans-serif labels, or proportional numbers.
- A second focus colour, or using volt for decoration or for selected states.
- Kickers or eyebrows (small label lines above a heading, card, or block). Headings speak for themselves; a panel about a single circuit names it on a line under the heading. (Field labels and table headers are not kickers.)
- Raw hex values, off-scale radii, hand-drawn chips, or duplicate controls for a setting that already has a home.
- Colour as the sole signal.
- Emoji, gradient washes, or coloured left-border cards.
