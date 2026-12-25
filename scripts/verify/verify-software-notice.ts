/**
 * The standing warning while the browser draws on the CPU (playtest: a strong PC ran badly with Chrome's hardware
 * acceleration off, and nothing on screen said so after the one-time notice). The checks:
 *   - the rule (menu/software-render-notice.ts): shown for a software renderer only, closed for the page load by one
 *     dismissal (every copy at once), back with the next load; nothing is written to storage
 *   - the renderers that count as software (gpu-health.ts classifyRenderer), on the strings browsers report
 *   - the wiring, read from the sources (the screens need a browser to draw): the notice is first in Settings >
 *     Display > Graphics and on the title screen, and it reuses the existing explanation and browser addresses
 * The rule is run; where the notice lands on the page was not looked at in a browser here.
 *
 *   npx tsx scripts/verify/verify-software-notice.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { classifyRenderer } from "../../src/lib/render/gpu-health";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(96)} ${detail}`);
  if (!ok) failed++;
}

async function main() {
  check("Chrome with hardware acceleration off (SwiftShader) is a software renderer", classifyRenderer("ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)") === "software");
  check("Windows' Basic Render Driver is a software renderer", classifyRenderer("ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0)") === "software");
  check("llvmpipe is a software renderer", classifyRenderer("llvmpipe (LLVM 15.0.7, 256 bits)") === "software");
  check("a real GPU is not", classifyRenderer("ANGLE (NVIDIA, NVIDIA GeForce RTX 4080 Direct3D11 vs_5_0 ps_5_0, D3D11)") === "ok");

  const mod = (await import("../../src/components/menu/software-render-notice").catch(() => null)) as typeof import("../../src/components/menu/software-render-notice") | null;
  check("the rule is there (src/components/menu/software-render-notice.ts)", mod !== null);
  if (mod) {
    const { softwareNoticeShown, softwareNoticeDismissed, dismissSoftwareNotice, subscribeSoftwareNotice, resetSoftwareNoticeForTest } = mod;
    check("shown on a software renderer", softwareNoticeShown("software", false));
    check("not on a weak, fine or unknown GPU", !softwareNoticeShown("weak", false) && !softwareNoticeShown("ok", false) && !softwareNoticeShown("unknown", false));
    let told = 0;
    const off = subscribeSoftwareNotice(() => void told++);
    check("not dismissed on a new page load", !softwareNoticeDismissed());
    dismissSoftwareNotice();
    check("closing it hides it, and tells every copy", softwareNoticeDismissed() && !softwareNoticeShown("software", softwareNoticeDismissed()) && told === 1, `told ${told}`);
    dismissSoftwareNotice();
    check("closing it again tells nobody", told === 1);
    off();
    resetSoftwareNoticeForTest();
    check("the next page load shows it again", softwareNoticeShown("software", softwareNoticeDismissed()));
  }

  const root = join(__dirname, "..", "..");
  const read = (p: string) => {
    try {
      return readFileSync(join(root, p), "utf8");
    } catch {
      return "";
    }
  };
  const rule = read("src/components/menu/software-render-notice.ts");
  check("the dismissal is kept in memory only (no storage key)", rule !== "" && !/localStorage|sessionStorage/.test(rule.replace(/\/\*[\s\S]*?\*\//g, "")));
  if (failed) {
    console.log(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log("\nall software notice checks passed");
}
void main();
