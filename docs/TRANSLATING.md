# Translating

All localisable text in LibreCorsa lives in JSON message catalogs organised by feature area under `src/i18n/messages/<language>/`. English (`en`) is the canonical source. Every other language mirrors that structure, and a missing key shows in English in the game. `verify-i18n` fails until every language has every English key, so add a new string to all of them in the same change.

Players choose their display language under **Settings > Interface > Language**. The default **Automatic** option follows the browser's locale whenever a matching translation exists.

## What is translated

Menus, Settings, first-run setup, the HUD and its layouts, lap boards, account screens, the home page, and in-game messages all load their text from the message files: about 5,100 messages across 14 languages (English plus 13 translations). Run `npm run i18n:status` for exact counts. To spot untranslated text in the UI, open the game with `?lang=en-XA` (for example, `https://librecorsa.org/play?lang=en-XA`): this pseudo-language accents and brackets every string loaded from the catalog, so any plain English on screen is not yet in the message files.

The following areas stay in English intentionally:

- About, privacy, press, stats, and admin pages
- People's names, mod and model titles, website names, and licence names in credits (surrounding text in the Credits and Source panels is translated)
- Car, circuit, and driver names, plus car and circuit descriptions
- Text in bug reports and wheel diagnostics
- Race-control messages generated inside the simulation worker

## Adding a new language

```bash
npm run i18n:add -- tr "Türkçe"
```

Pass a standard browser language tag (`tr`, `pt-BR`, `zh-Hant`) followed by the language's endonym (its own name, shown in the **Language** picker). Append `--rtl` for right-to-left scripts. The script scaffolds empty area files under `src/i18n/messages/<code>/` and registers the locale in `src/i18n/catalogs.ts`.

## Translating with an AI model

1. **Export missing strings:**

   ```bash
   npm run i18n:missing -- tr --out tr.json
   ```

   Each entry contains the English string, an optional context `note`, and an empty `translation` field. Because the full catalog is about 5,100 messages (more than a model returns in one reply), split it: `--area hud` exports a single area, and `--max 300` splits the output into files of at most 300 messages (`tr.1.json`, `tr.2.json`…). Translate each file in its own request.

2. **Translate using the language glossary:**

   Send each JSON chunk to the model with the rules below. If a glossary exists at `src/i18n/glossary/<language>.md` (defining recurring sim-racing terminology and form of address), include it so new strings stay consistent with the rest of the UI. Example prompt:

   > Translate the "en" text of every entry in this JSON into Turkish for the "translation" field, for the interface of a racing simulator. Keep the JSON keys and structure exactly. Use the "note" to see where the text appears. Keep every `{placeholder}` and `<tag>` exactly as written, untranslated. In `{count, plural, ...}` and `{x, select, ...}` blocks keep the keyword and the argument name, translate only the text inside the braces, and use your language's plural categories. Keep it as short as the English: most of it is buttons and labels. Leave car names, circuit names, LibreCorsa and the abbreviations DRS, ERS, ABS, TC, MFD, HUD, FFB and km/h as they are. Use sim racing terms the way that language's sim racers do.

3. **Merge and validate:**

   ```bash
   npm run i18n:merge -- tr tr.1.json tr.2.json tr.3.json
   ```

   The merge tool validates every translation against the English source for ICU syntax, placeholders, plurals, and tags. Invalid entries are reported and skipped so you can fix them and re-run the merge.

4. **Update the glossary:** Whenever you settle on a translation for a recurring sim-racing term, add it to `src/i18n/glossary/<language>.md`.

5. **Verify in code and in-game:** Run `npm run i18n:status` and `npx tsx scripts/verify/verify-i18n.ts`, then open the game with `?lang=tr` (or pick the language in Settings) to check for truncation or layout overflow.

## Message formatting rules

- **Placeholders:** Keep `{name}` tokens verbatim and untranslated, placed where natural grammar requires.
- **ICU plurals:** In blocks like `{count, plural, one {# lap} other {# laps}}`, `#` renders the number. Use your language's standard CLDR plural categories (`one`, `few`, `many`, `other`, etc.).
- **Rich-text tags:** In strings like `<n>#</n> turns`, tags apply styling; keep them wrapped around the matching translated span.
- **Translator notes:** Check `src/i18n/notes/<area>.json` for UI context whenever an English label looks ambiguous in isolation.
- **Normal capitalisation:** Write labels in normal sentence case even when the UI renders them in all caps. Because LibreCorsa sets the document `lang` attribute, CSS handles locale-aware uppercasing (such as Turkish `i` → `İ`).

## Developer guide: adding UI text

- **Inside React components:** Call `const t = useTranslations("menu.title")` and render `t("drive")` or `t("lapTimesBest", { time })`. Add the source string to `src/i18n/messages/en/menu.json`. Keys are strongly typed, so missing keys fail `npx tsc --noEmit`.
- **Outside React (canvas HUD, toasts):** Import `t("hud.x.y")` from `@/i18n/runtime` and call it at render or display time so live language switches apply immediately. Use `upper(text)` for locale-aware uppercasing.
- **Inside `src/lib`:** Use `text("game.weather.clear")` from `@/lib/text`. It has no React or client-runtime dependencies, so it is safe to import from the race server, simulation worker, and static pages (returning the active locale in the browser and English elsewhere). Shared lookup tables expose localised strings via getters while preserving their object shape; hot-loop code caches translated strings once per locale with `perLanguage` (`@/lib/per-language`).
- **Keep sentences whole:** Store one complete message per sentence using placeholders for dynamic values. Never concatenate fragments, as word order varies across languages.
- **One key per context:** Give distinct contexts separate keys (for example, `"Off"` on a toggle switch vs. `"Off"` for a track-limits rule), since translators cannot see the screen.
- **Translate labels, never data:** Only localise user-facing labels. IDs, persisted settings values, wire protocol tokens, code comparisons, ghost files, bug reports, and diagnostics must remain canonical.
- **Add context notes:** Document short or ambiguous strings in `src/i18n/notes/<area>.json`.
- **Right-to-left (Arabic) layout:** Use CSS logical properties rather than physical left/right utilities (`ms-2`, `pe-4`, `start-0`, `text-end`, `border-s`, `rounded-e-md`) so layouts mirror in RTL while rendering identically in LTR. Check with `node scripts/i18n/logical-classes.mjs --check` (or auto-convert with `--write`). Keyboard arrow navigation in horizontal lists (`Tabs`, `Segmented`) flips automatically when `getComputedStyle(el).direction === "rtl"`. The on-track race HUD (`dir="ltr"` in `F1TelemetryHud`) and slider tracks stay left-to-right across all languages, while directional icons (`next`, `previous`, `back`) mirror automatically.
- **Verification:** `scripts/verify/verify-i18n.ts` runs as part of `npm run verify`, confirming every English message parses cleanly and every translation has every key and preserves its placeholders and tags.
