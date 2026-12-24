/**
 * Pictures of the RS 5 DTM's DDU 10 pages, and a page that runs them live:
 *
 *   npx tsx scripts/cars/render-ddu10.ts <folder>            every still, and ddu10-demo.html to open in a browser
 *   npx tsx scripts/cars/render-ddu10.ts --model-still       the race page the car model wears until the game draws one
 *                                                            (scripts/cars/audi_rs5_dtm/ddu10_page.png)
 *
 * Needs Chrome; `CAR_THUMBS_CHROME` names another Chromium.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import sharp from "sharp";

const HERE = join(process.cwd(), "scripts/cars");

async function main(arg: string | undefined): Promise<void> {
  if (!arg) throw new Error("usage: npx tsx scripts/cars/render-ddu10.ts <folder> | --model-still");
  const bundle = await build({ entryPoints: [join(HERE, "ddu10/demo.ts")], bundle: true, write: false, format: "iife", minify: true, target: "es2022" });
  const script = bundle.outputFiles[0].text.replaceAll("</script", "<\\/script");
  const html = readFileSync(join(HERE, "ddu10/demo.html"), "utf8").replace("/* BUNDLE */", () => script);

  const browser = await chromium.launch({
    headless: true,
    ...(process.env.CAR_THUMBS_CHROME ? { executablePath: process.env.CAR_THUMBS_CHROME } : { channel: "chrome" }),
  });
  try {
    const page = await browser.newPage();
    page.on("pageerror", (e) => {
      throw e;
    });
    await page.setContent(html);
    const png = (url: string) => Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
    const take = (name: string, at?: number) => page.evaluate(([n, ms]) => window.ddu10.still(n as string, ms as number), [name, at ?? -7_000] as const);
    if (arg === "--model-still") {
      const { screen } = await take("race");
      writeFileSync(join(HERE, "audi_rs5_dtm/ddu10_page.png"), await sharp(png(screen)).png({ palette: true, compressionLevel: 9 }).toBuffer());
    } else {
      mkdirSync(arg, { recursive: true });
      writeFileSync(join(arg, "ddu10-demo.html"), html);
      for (const name of await page.evaluate(() => window.ddu10.names)) {
        const { screen, unit } = await take(name);
        writeFileSync(join(arg, `${name}.png`), png(screen));
        writeFileSync(join(arg, `${name}-unit.png`), png(unit));
      }
    }
  } finally {
    await browser.close();
  }
}

main(process.argv[2]).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
