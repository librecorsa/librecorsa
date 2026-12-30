/**
 * The title menu on a phone (playtest: a mobile player could not find Multiplayer). Read from the sources: the menu
 * needs a browser to lay out, and it was not looked at in one here, so these checks hold the markup the layout rests
 * on, not the pixels.
 *   - Multiplayer is in the title screen's first group, right after Drive, Race the AI and (where there is one) Career,
 *     with no breakpoint hiding it; the rows' phone heights keep that group short (the sums below)
 *   - with a panel open the side menu is hidden below lg, so the panel carries its own way back: a "Main menu" button
 *     above the panel, shown below lg only, that goes to the menu itself (not to where the panel was opened from)
 *
 *   npx tsx scripts/verify/verify-title-phone-menu.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(96)} ${detail}`);
  if (!ok) failed++;
}

const root = join(__dirname, "..", "..");
const title = readFileSync(join(root, "src/components/menu/TitleMenu.tsx"), "utf8");
const shell = readFileSync(join(root, "src/components/menu/menu-shell.tsx"), "utf8");

const firstGroup = /<HeroAction id=\{drive\.id\} label=\{drive\.label\} detail=\{drive\.detail\} onClick=\{drive\.run!\}(?: sound="start")? \/>\s*\{byId\(modes\)\.map\(\(item\) => row\(item, "lg"\)\)\}/;
// A hill climb has its weekend where the other circuits have Race the AI
const modes = /const modes = hillClimb \? \["weekend", "career", "multiplayer", "challenge"\] : \["race", "career", "multiplayer", "challenge", "weekend"\];/;
check("Multiplayer is in the title screen's first group, after Drive, Race the AI and Career", firstGroup.test(title) && modes.test(title));
const item = title.slice(title.indexOf('id: "multiplayer",'), title.indexOf('id: "multiplayer",') + 400);
check("... on every screen (the item has no `hidden`, the group no breakpoint that hides it)", !/hidden/.test(item.slice(0, item.indexOf("},"))));

// The heights the phone layout gives that group (Tailwind's spacing unit is 4 px): Drive, then three rows above
// Multiplayer's own. Portrait 390x844 and landscape 844x390 both get the `phone` sizes
const px = (cls: string, variant: string) => {
  const m = new RegExp(`${variant}:min-h-(\\d+(?:\\.\\d+)?)`).exec(cls);
  return m ? Number(m[1]) * 4 : NaN;
};
const lgRow = /lg: \{\s*box: "([^"]+)"/.exec(shell)?.[1] ?? "";
const hero = /hero: \{\s*box: "([^"]+)"/.exec(shell)?.[1] ?? "";
const rowPx = px(lgRow, "phone");
const heroPx = Math.max(px(hero, "phone"), px(hero, "short"));
// A row with a detail line under its label is taller than its minimum: allowed 60 px each
const groupToMultiplayer = heroPx + 3 * Math.max(rowPx, 60) + 3 * 4;
check("a phone's rows are at most 44 px and Drive at most 60 px", rowPx <= 44 && heroPx <= 60, `row ${rowPx}px, Drive ${heroPx}px`);
// Landscape is the tight one: 390 px tall, 16 px top padding, a one-line header (~44 px) and a 16 px gap above the menu
const landscapeBottom = 16 + 44 + 16 + groupToMultiplayer;
check("Multiplayer's row ends above the fold of a 390 px tall screen (by the classes' sizes)", landscapeBottom <= 390, `ends at about ${landscapeBottom}px of 390`);

// (the panel view's rail is a MarkedRail, the nav with the sliding chosen fill (menu-shell.tsx), and its PanelFrame
// takes its props one to a line)
const panelStart = title.indexOf("/* Panel view: slim rail + the panel's sheet */");
const panelView = title.slice(panelStart, title.indexOf("<PanelFrame", panelStart));
check("with a panel open the side menu is hidden below lg", /<(?:nav|MarkedRail)\b[\s\S]{0,300}?className="flex flex-col gap-0\.5 max-lg:hidden"\s+data-nav-zone="rail"/.test(panelView) && /<nav ref=\{ref\} className=\{cx\("relative", className\)\} \{\.\.\.rest\}>/.test(shell));
const back = /<Button\b[^\n]*className="[^"\n]*\blg:hidden\b[^"\n]*">\s*\{t\("mainMenu"\)\}\s*<\/Button>/.exec(panelView)?.[0] ?? "";
check('... so the panel has a "Main menu" button above it, below lg only', back !== "");
check("... a raised button, not a ghost one", /variant="secondary"/.test(back));
check("... that goes to the menu itself, wherever the panel was opened from", /onClick=\{toMainMenu\}/.test(back) && /const toMainMenu = \(\) => \{\s*returnToRef\.current = null;\s*closePanel\(\);\s*\};/.test(title));

if (failed) {
  console.log(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log("\nall title phone menu checks passed");
