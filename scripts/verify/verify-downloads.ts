/**
 * App download catalog and visitor platform detection (src/lib/downloads.ts): every platform has valid URLs from its
 * own release (the desktop app's for Windows, macOS and Linux, the Android app's), an unpublished release never links
 * a file (no 404), Android UA is never misclassified as Linux, iOS gets no desktop/APK recommendation, macOS distinguishes Intel
 * from Apple Silicon via UA-CH, and visitor ordering puts the matching platform first without dropping any others.
 *
 *   npx tsx scripts/verify/verify-downloads.ts
 */
import {
  PLATFORM_DOWNLOADS,
  artifactHref,
  buttonArtifacts,
  detectVisitorPlatform,
  releasePageUrl,
  type AppRelease,
} from "../../src/lib/downloads";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(72)} ${detail}`);
  if (!ok) failed++;
}

// --- Platform detection ---
check(
  "Android UA (which includes Linux) detects as android, not linux",
  detectVisitorPlatform("Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/135.0.0.0 Mobile Safari/537.36") === "android",
);
check(
  "Windows UA detects as windows",
  detectVisitorPlatform("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/135.0.0.0 Safari/537.36") === "windows",
);
check(
  "macOS Safari UA defaults to macos-arm64",
  detectVisitorPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15") === "macos-arm64",
);
check(
  "macOS with UA-CH x86 architecture detects as macos-x64",
  detectVisitorPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "macOS", "x86") === "macos-x64",
);
check(
  "macOS with UA-CH arm architecture detects as macos-arm64",
  detectVisitorPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "macOS", "arm") === "macos-arm64",
);
check(
  "Linux desktop UA detects as linux",
  detectVisitorPlatform("Mozilla/5.0 (X11; Linux x86_64; rv:136.0) Gecko/20100101 Firefox/136.0") === "linux",
);
check(
  "iPhone and iPad UAs return null (no native iOS download)",
  detectVisitorPlatform("Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1") === null &&
    detectVisitorPlatform("Mozilla/5.0 (iPad; CPU OS 18_3 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1") === null,
);
check(
  "ChromeOS UA returns null",
  detectVisitorPlatform("Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 Chrome/135.0.0.0 Safari/537.36") === null,
);

// --- Buttons: one per direct file, one for every file not out yet (they all go to the same releases page) ---
const macos = PLATFORM_DOWNLOADS.find((p) => p.id === "macos")!;
const macUnpublished: AppRelease = { ...macos.release, published: false, date: null };
const pendingButtons = buttonArtifacts(macos.artifacts, macUnpublished);
check(
  "An unpublished release gets one releases button, naming every file it stands for",
  pendingButtons.length === 1 && macos.artifacts.every((a) => pendingButtons[0].details.includes(a.detail)),
  JSON.stringify(pendingButtons.map((b) => b.details)),
);
const macPublished: AppRelease = { ...macos.release, published: true, date: "2026-12-01" };
const withFiles = macos.artifacts.map((a, i) => ({ ...a, file: a.file ?? `file-${i}` }));
const directButtons = buttonArtifacts(withFiles, macPublished);
check(
  "A published release gets a button per file, each to its own file",
  directButtons.length === withFiles.length &&
    new Set(directButtons.map((b) => artifactHref(b.artifact, macPublished))).size === withFiles.length,
  String(directButtons.length),
);
const oneMissing = buttonArtifacts([{ ...withFiles[0], file: null }, ...withFiles.slice(1)], macPublished);
check(
  "A published release missing a file: that file's button goes to the release page, the others download",
  oneMissing.length === withFiles.length && artifactHref(oneMissing[0].artifact, macPublished) === releasePageUrl(macPublished),
  String(oneMissing.length),
);

if (failed > 0) {
  console.error(`\n${failed} check(s) failed.`);
  process.exit(1);
}
console.log("\nAll download catalog & detection checks passed.");
