// Builds the offline launcher (launcher/*.go) into launcher/dist/<os>-<arch>/, and with --bundle packages it as the
// LibreCorsa app for each platform, with the game's export (`out/` from `npm run build`) and the converter
// (launcher/converter/build.mjs) inside:
//
//   macOS     dist/darwin-<arch>/LibreCorsa.app   Contents/MacOS/librecorsa, Contents/Resources/{game,converter,art,icon.icns},
//             Info.plist (no Dock icon: the game's window is the app); signed when built on a Mac (codesign): ad hoc,
//             or with --sign's Developer ID for notarisation (signApp)
//             → dist/LibreCorsa-<version>-mac-<arch>.zip, and .dmg when hdiutil is there (signed too with --sign)
//   Windows   dist/windows-amd64/LibreCorsa/      LibreCorsa.exe (a window app with its icon and version), game, converter, art,
//             ffb (the force feedback helper: FfbHelper.cs, and FfbHelper.exe when built on Windows)
//             → dist/LibreCorsa-<version>-win-x64.zip
//   Linux     dist/linux-amd64/LibreCorsa/        librecorsa, game, converter, art, librecorsa.desktop, librecorsa.png
//             → dist/LibreCorsa-<version>-linux-x64.tar.gz
//
// art/ is the launcher art (public/press/launcher, without the web thumbnails): the cover, wide cover, background,
// logo and icons game launchers ask for, which the launcher's "Add to Steam" copies into Steam (steam.go).
//
// Each archive holds that one folder, as the launcher's self-update unpacks it (update.go; tools/release pack). The
// player's own folders aren't in it: the launcher makes them in Documents/LibreCorsa.
//
// update-key.pub, when it is there, is built in as the key updates must be signed with (npm run launcher:keygen);
// without it a build only tells the player a newer release is out.
//
// Usage: npm run launcher:build [-- --bundle] [-- --only darwin-arm64,linux-amd64] [-- --version 1.2.3]
//          [-- --no-archive]     the folders only (CI signs the Windows launcher, then packs)
//          [-- --archive-only]   pack folders built earlier
//          [-- --program <file>]     carry this program instead of building the Go launcher: the Rust one for the one
//                                    target (crates/lc-desktop, release-desktop-v4.yml), which has its update key and
//                                    wheel support in it; LibreCorsa.exe gets its icon and version here
//          [-- --test-build]     a build to try beside the LibreCorsa installed (launcher/testbuild.go): its own folder
//                                    ("LibreCorsa Test") and archive name, no updates. The export it carries must be
//                                    built with NEXT_PUBLIC_TEST_BUILD=1 (src/lib/test-build.ts)
//          [-- --update-key <file>]  build in another key than update-key.pub (a test's throwaway one)
//          [-- --sign <identity>]    sign the macOS app and .dmg with this identity (or LAUNCHER_SIGN_IDENTITY): a
//                                    Developer ID Application certificate's name or SHA-1 in the keychain, or `-` for
//                                    the same steps ad hoc
// Needs Go (launcher/go.mod names the version). The Windows icon and version are made by a pinned go-winres, fetched by
// `go run` on first use (it never enters go.mod).
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, closeSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { requireSimWasm } from "../scripts/site/require-sim-wasm.mjs";

const launcherDir = dirname(fileURLToPath(import.meta.url));
const repoDir = join(launcherDir, "..");
const distDir = join(launcherDir, "dist");
const outDir = join(repoDir, "out");
/** The app's icons: icon.icns (macOS), icon.ico (Windows), icon.png (Linux) */
const iconsDir = join(launcherDir, "icons");
/** The launcher art (npm run launcher-art), carried in each app as art/: its files, not its thumbs/ for the web */
const artDir = join(repoDir, "public", "press", "launcher");

/** The platforms a release is built for: the same as internal/release Targets, whose archive names tools/release checks */
const TARGETS = [
  { os: "darwin", arch: "arm64", label: "mac-arm64", format: "zip" },
  { os: "darwin", arch: "amd64", label: "mac-x64", format: "zip" },
  { os: "windows", arch: "amd64", label: "win-x64", format: "zip" },
  { os: "linux", arch: "amd64", label: "linux-x64", format: "tar.gz" },
];

/** Makes the Windows launcher's resources (icon, version, manifest): pinned, run with `go run`, so never in go.mod */
const GO_WINRES = "github.com/tc-hib/go-winres@v0.3.3";

const args = process.argv.slice(2);
const flagValue = (name) => {
  const at = args.findIndex((a) => a === name || a.startsWith(`${name}=`));
  if (at < 0) return null;
  return args[at].includes("=") ? args[at].slice(name.length + 1) : (args[at + 1] ?? "");
};
const archiveOnly = args.includes("--archive-only");
const bundle = args.includes("--bundle") || archiveOnly;
const archives = bundle && !args.includes("--no-archive");
const onlyValue = flagValue("--only");
const only = onlyValue === null ? null : onlyValue.split(",").filter(Boolean);
const names = TARGETS.map((t) => `${t.os}-${t.arch}`);
const unknown = (only ?? []).filter((n) => !names.includes(n));
if (unknown.length || only?.length === 0) {
  console.error(`--only ${unknown.join(",") || "(nothing)"}: the targets are ${names.join(", ")}`);
  process.exit(1);
}
const targets = only ? TARGETS.filter((t) => only.includes(`${t.os}-${t.arch}`)) : TARGETS;

const version = flagValue("--version") || JSON.parse(readFileSync(join(repoDir, "package.json"), "utf8")).version;
const versionMatch = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:-[0-9A-Za-z.-]+)?$/.exec(version);
if (!versionMatch) {
  console.error(`--version ${version}: a version is MAJOR.MINOR.PATCH, with an optional -prerelease`);
  process.exit(1);
}
/** The version as Windows and macOS take it: numbers only */
const numericVersion = versionMatch.slice(1, 4).join(".");

/** A test build: the launcher keeps apart from the one installed (testbuild.go), and so do the names it is packed under */
const testBuild = args.includes("--test-build");
const appName = testBuild ? "LibreCorsa Test" : "LibreCorsa";
const archiveName = testBuild ? "LibreCorsa-Test" : "LibreCorsa";

/** The macOS signing identity (signApp), or "" to sign the app ad hoc as a whole */
const signIdentity = flagValue("--sign") ?? process.env.LAUNCHER_SIGN_IDENTITY ?? "";
if (args.some((a) => a === "--sign" || a.startsWith("--sign=")) && !signIdentity) {
  console.error("--sign needs an identity: a Developer ID Application certificate's name or SHA-1, or - for ad hoc");
  process.exit(1);
}

/** The program the app carries instead of the Go launcher (--program), or "" to build that */
const program = flagValue("--program") ?? "";
if (args.some((a) => a === "--program" || a.startsWith("--program="))) {
  if (!bundle || archiveOnly || targets.length !== 1) {
    console.error("--program goes with --bundle and --only <the one target it was built for>");
    process.exit(1);
  }
  if (!program || !existsSync(program)) {
    console.error(`--program ${program || "(nothing)"}: no such file`);
    process.exit(1);
  }
}

if (bundle && !archiveOnly && !existsSync(join(outDir, "index.html"))) {
  console.error("out/index.html not found: run npm run build first (--bundle copies the game's export)");
  process.exit(1);
}
if (bundle && !archiveOnly) requireSimWasm(outDir, "out/");
if (testBuild && program) {
  console.error("--test-build is the Go launcher's: a --program is built as one, or not, before it comes here");
  process.exit(1);
}
// The page and the launcher around it must agree: the page's words, its force feedback port, its accounts
if (bundle && !archiveOnly && testBuild !== readFileSync(join(outDir, "index.html"), "utf8").includes("data-test-build")) {
  console.error(testBuild
    ? "out/ isn't a test build's export: run npm run build with NEXT_PUBLIC_TEST_BUILD=1 first"
    : "out/ is a test build's export (NEXT_PUBLIC_TEST_BUILD=1), and this isn't --test-build");
  process.exit(1);
}

/** The art files a release carries: the regular files directly in public/press/launcher (not thumbs/) */
const artFiles = () => {
  const files = readdirSync(artDir, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.(jpg|png|svg|ico)$/.test(e.name))
    .map((e) => e.name);
  if (!files.length) throw new Error(`${relative(repoDir, artDir)} holds no launcher art (npm run launcher-art)`);
  return files;
};

const run = (cmd, argv, opts = {}) => execFileSync(cmd, argv, { stdio: "inherit", ...opts });
const has = (cmd) => spawnSync(process.platform === "win32" ? "where" : "which", [cmd], { stdio: "ignore" }).status === 0;
const goTool = (argv, opts = {}) => execFileSync("go", ["run", "./tools/release", ...argv], { cwd: launcherDir, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], ...opts });

/** The update key built in: update-key.pub's keys (or --update-key's), checked by tools/release */
const updateKeys = () => {
  const file = flagValue("--update-key") || join(launcherDir, "update-key.pub");
  if (!existsSync(file)) {
    console.warn(`${relative(repoDir, file)} isn't there: this build can't update itself, only say a newer release is out (npm run launcher:keygen)`);
    return "";
  }
  return goTool(["pubkeys", resolve(file)]).trim();
};

/**
 * What of out/ a release leaves behind: Cloudflare's `_headers` (the launcher sets its own), a clone's test packages
 * (`mods/`: the player's mods folder stands in for them), source maps, and what a file manager leaves
 */
const leftOut = (rel) => {
  const parts = rel.split(/[\\/]/);
  const base = parts[parts.length - 1];
  return rel === "_headers" || parts[0] === "mods" || base.endsWith(".map") || base === ".DS_Store" || base.toLowerCase() === "thumbs.db";
};

const xml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The macOS app's Info.plist. LSUIElement: no Dock icon or menu, since the game's window is the app. */
const infoPlist = () => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>${appName}</string>
  <key>CFBundleExecutable</key>
  <string>librecorsa</string>
  <key>CFBundleIconFile</key>
  <string>icon</string>
  <key>CFBundleIdentifier</key>
  <string>org.librecorsa.launcher${testBuild ? ".test" : ""}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>${appName}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${xml(numericVersion)}</string>
  <key>CFBundleVersion</key>
  <string>${xml(numericVersion)}</string>
  <key>LSApplicationCategoryType</key>
  <string>public.app-category.racing-games</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSDocumentsFolderUsageDescription</key>
  <string>LibreCorsa keeps your mods, and the circuits and cars you convert, in Documents/LibreCorsa.</string>
  <key>NSHumanReadableCopyright</key>
  <string>LibreCorsa contributors, AGPL-3.0</string>
</dict>
</plist>
`;

/** The Linux app's .desktop entry: the launcher writes it into the app menu with the folder's own paths (desktopentry.go) */
const DESKTOP_ENTRY = `[Desktop Entry]
Type=Application
Name=LibreCorsa
GenericName=Racing simulator
Comment=Open-source racing simulator
Exec=librecorsa
TryExec=librecorsa
Icon=librecorsa
Terminal=false
Categories=Game;Simulation;
Keywords=racing;sim;motorsport;
`;

/** Each target's folder: where its binary goes, and what is packed */
const layout = ({ os, arch }) => {
  const dir = join(distDir, `${os}-${arch}`);
  if (!bundle) return { dir, binary: join(dir, os === "windows" ? "librecorsa.exe" : "librecorsa") };
  if (os === "darwin") {
    const root = join(dir, `${appName}.app`);
    return { dir, root, binary: join(root, "Contents", "MacOS", "librecorsa"), resources: join(root, "Contents", "Resources") };
  }
  const root = join(dir, appName);
  return { dir, root, binary: join(root, os === "windows" ? "LibreCorsa.exe" : "librecorsa"), resources: root };
};

/** Writes the Windows resources (icon, version, manifest) as a .syso the Go build links in; returns it to remove after */
const windowsResources = () => {
  const four = `${numericVersion}.0`;
  const out = join(launcherDir, "rsrc");
  const argv = [
    "run", GO_WINRES, "simply", "--arch", "amd64", "--out", out, "--manifest", "gui",
    "--icon", join(iconsDir, "icon.ico"),
    "--product-name", appName, "--file-description", appName,
    "--product-version", four, "--file-version", four,
    "--copyright", "LibreCorsa contributors, AGPL-3.0", "--original-filename", "LibreCorsa.exe",
  ];
  const res = spawnSync("go", argv, { cwd: launcherDir, stdio: "inherit", env: { ...process.env, GOOS: "", GOARCH: "" } });
  const syso = `${out}_windows_amd64.syso`;
  if (res.status !== 0 || !existsSync(syso)) {
    if (bundle) throw new Error(`${GO_WINRES} failed: a release's launcher needs its icon and version`);
    console.warn(`${GO_WINRES} failed: building without the icon`);
    return null;
  }
  return syso;
};

/**
 * Puts the same resources into a finished Windows program (--program): the Rust launcher has none of its own. It
 * changes the file, so it goes before signing.
 */
const addWindowsResources = (exe) => {
  const four = `${numericVersion}.0`;
  // Its paths are relative to the file's own folder
  const list = join(distDir, "winres.json");
  const english = "0409";
  writeFileSync(list, JSON.stringify({
    RT_GROUP_ICON: { "#1": { [english]: relative(distDir, join(iconsDir, "icon.ico")).replaceAll("\\", "/") } },
    // What `simply --manifest gui` writes (windowsResources)
    RT_MANIFEST: { "#1": { [english]: { "dpi-awareness": "per monitor v2", "use-common-controls-v6": true } } },
    RT_VERSION: { "#1": { [english]: { info: { [english]: {
      ProductName: "LibreCorsa", FileDescription: "LibreCorsa", LegalCopyright: "LibreCorsa contributors, AGPL-3.0", OriginalFilename: "LibreCorsa.exe",
    } } } } },
  }));
  try {
    run("go", ["run", GO_WINRES, "patch", "--in", list, "--no-backup", "--product-version", four, "--file-version", four, exe], {
      cwd: launcherDir,
      env: { ...process.env, GOOS: "", GOARCH: "" },
    });
  } finally {
    rmSync(list, { force: true });
  }
};

/** The force feedback helper's version information, compiled in beside FfbHelper.cs: the app's name and version */
const ffbHelperAssemblyInfo = () => {
  const four = `${numericVersion}.0`;
  return [
    "using System.Reflection;",
    '[assembly: AssemblyProduct("LibreCorsa")]',
    '[assembly: AssemblyTitle("LibreCorsa force feedback helper")]',
    '[assembly: AssemblyCopyright("LibreCorsa contributors, AGPL-3.0")]',
    `[assembly: AssemblyVersion("${four}")]`,
    `[assembly: AssemblyFileVersion("${four}")]`,
    `[assembly: AssemblyInformationalVersion("${four}")]`,
    "",
  ].join("\n");
};

/** codesign's arguments for signIdentity: a secure timestamp, which notarisation needs (none for ad hoc, which can't) */
const signArgs = () => ["--force", "--sign", signIdentity, signIdentity === "-" ? "--timestamp=none" : "--timestamp"];

/** Mach-O magic numbers, 32 and 64 bit, either byte order */
const MACH_O = new Set([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe]);

/**
 * Whether file is a program or library macOS would run (Mach-O, or universal). A universal binary's magic is also a
 * Java class file's; the next four bytes tell them apart: the count of architectures, or a class file's version (45 or
 * more).
 */
const isMachO = (file) => {
  const head = Buffer.alloc(8);
  const fd = openSync(file, "r");
  try {
    if (readSync(fd, head, 0, 8, 0) < 8) return false;
  } finally {
    closeSync(fd);
  }
  const magic = head.readUInt32BE(0);
  if (MACH_O.has(magic)) return true;
  const count = head.readUInt32BE(4);
  return (magic === 0xcafebabe || magic === 0xcafebabf) && count > 0 && count < 45;
};

/**
 * Signs the macOS app with signIdentity for notarisation, inside out: every Mach-O in the app other than the launcher
 * on its own (deepest first), then the app, whose signature covers the launcher and seals every other file. Each is
 * signed with the hardened runtime (`--options runtime`) and a secure timestamp. No entitlements: the launcher is Go
 * built with CGO_ENABLED=0, so it makes no code at run time (no JIT) and loads no library but the system's; Python,
 * Node and uv run as programs of their own, from the toolchain folder, under their own signatures, never inside the
 * launcher; and the one AppleScript it runs (osascript's display dialog, dialog_other.go) talks to no other app. The
 * game and converter are files the launcher serves or hands to those programs, sealed by the app's signature (today
 * they hold no Mach-O; one that came in would be signed here). The app is checked after (codesign --verify --strict).
 */
const signApp = (root) => {
  const main = join(root, "Contents", "MacOS", "librecorsa");
  const programs = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name))
    .filter((f) => f !== main && isMachO(f))
    .sort((a, b) => b.split(/[\\/]/).length - a.split(/[\\/]/).length || a.localeCompare(b));
  for (const f of programs) {
    console.log(`signing ${relative(root, f)}`);
    run("codesign", [...signArgs(), "--options", "runtime", f]);
  }
  run("codesign", [...signArgs(), "--options", "runtime", root]);
  run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", root]);
};

const keys = archiveOnly || program ? "" : updateKeys();
const converterDir = join(distDir, "converter");
// The converter is the same for every platform (scripts, no programs): built once, copied into each
if (bundle && !archiveOnly) run(process.execPath, [join(launcherDir, "converter", "build.mjs"), "--out", converterDir]);

const pack = (t, l) => {
  const archive = join(distDir, `${archiveName}-${version}-${t.label}.${t.format}`);
  rmSync(archive, { force: true });
  goTool(["pack", "--out", archive, l.root], { stdio: "inherit" });
  const made = [archive];
  if (t.os === "darwin" && process.platform === "darwin" && has("hdiutil")) {
    // The disk image opens on the app beside a link to Applications, to drag it there
    const dmg = archive.replace(/\.zip$/, ".dmg");
    const link = join(l.dir, "Applications");
    rmSync(dmg, { force: true });
    rmSync(link, { force: true });
    symlinkSync("/Applications", link);
    try {
      run("hdiutil", ["create", "-quiet", "-volname", "LibreCorsa", "-srcfolder", l.dir, "-fs", "HFS+", "-format", "UDZO", "-ov", dmg]);
    } finally {
      unlinkSync(link);
    }
    // With a Developer ID, the disk image is signed too, so it can be notarised and stapled as the app is
    if (signIdentity) run("codesign", [...signArgs(), dmg]);
    made.push(dmg);
  }
  return made;
};

/** Builds the Go launcher for a target into `binary` */
const buildLauncher = (t, binary) => {
  // -trimpath and -buildvcs=false: the same source builds the same binary, whichever folder or checkout it is in.
  // Windows: a window app, with no console of its own (it attaches to a command prompt's; dialog_windows.go)
  const ldflags = [`-s -w -X main.version=${version}`];
  if (keys) ldflags.push(`-X main.updatePublicKeys=${keys}`);
  if (testBuild) ldflags.push("-X main.testBuild=1");
  if (t.os === "windows") ldflags.push("-H=windowsgui");
  const syso = t.os === "windows" ? windowsResources() : null;
  try {
    run("go", ["build", "-trimpath", "-buildvcs=false", "-ldflags", ldflags.join(" "), "-o", binary, "."], {
      cwd: launcherDir,
      env: { ...process.env, GOOS: t.os, GOARCH: t.arch, CGO_ENABLED: "0" },
    });
  } finally {
    if (syso) rmSync(syso, { force: true });
  }
};

for (const t of targets) {
  const l = layout(t);
  if (archiveOnly) {
    if (!existsSync(l.binary)) {
      console.error(`${relative(repoDir, l.binary)} isn't there: build it first (--bundle --no-archive)`);
      process.exit(1);
    }
    for (const f of pack(t, l)) console.log(relative(repoDir, f));
    continue;
  }
  rmSync(l.dir, { recursive: true, force: true });
  mkdirSync(dirname(l.binary), { recursive: true });

  if (program) {
    cpSync(program, l.binary);
    chmodSync(l.binary, 0o755);
    if (t.os === "windows") addWindowsResources(l.binary);
  } else buildLauncher(t, l.binary);
  if (!bundle) {
    console.log(relative(repoDir, l.binary));
    continue;
  }

  cpSync(outDir, join(l.resources, "game"), { recursive: true, filter: (src) => !leftOut(relative(outDir, src)) });
  cpSync(converterDir, join(l.resources, "converter"), { recursive: true, filter: (src) => !src.split(/[\\/]/).includes("__pycache__") });
  mkdirSync(join(l.resources, "art"));
  for (const f of artFiles()) cpSync(join(artDir, f), join(l.resources, "art", f));
  if (t.os === "windows" && !program) {
    // The wheel helper the app's force feedback bridge runs (ffbrelay.go), built as `npm run ffb` builds it: with the
    // C# compiler Windows ships. Off Windows only its source goes in, which the app builds on the player's PC
    const ffbDir = join(l.resources, "ffb");
    const helperSrc = join(repoDir, "scripts", "ffb-bridge", "FfbHelper.cs");
    mkdirSync(ffbDir);
    cpSync(helperSrc, join(ffbDir, "FfbHelper.cs"));
    const windir = process.env.WINDIR ?? "C:\\Windows";
    const csc = process.platform !== "win32" ? undefined : ["Framework64", "Framework"]
      .map((fw) => join(windir, "Microsoft.NET", fw, "v4.0.30319", "csc.exe"))
      .find((p) => existsSync(p));
    if (csc) {
      // The helper carries the app's product name and version, as LibreCorsa.exe does (windowsResources): SignPath
      // signs both and checks the product version on each
      const info = join(launcherDir, "FfbHelperInfo.cs");
      writeFileSync(info, ffbHelperAssemblyInfo());
      try {
        run(csc, ["-nologo", "-optimize+", "-target:exe", `-out:${join(ffbDir, "FfbHelper.exe")}`, helperSrc, info]);
      } finally {
        rmSync(info, { force: true });
      }
    } else console.warn(`${relative(repoDir, ffbDir)}: FfbHelper.exe not built (csc.exe is on Windows only); the app builds it from FfbHelper.cs`);
  }
  if (t.os === "darwin") {
    cpSync(join(iconsDir, "icon.icns"), join(l.resources, "icon.icns"));
    writeFileSync(join(l.root, "Contents", "Info.plist"), infoPlist());
    writeFileSync(join(l.root, "Contents", "PkgInfo"), "APPL????");
    // Without --sign, signed ad hoc: one signature over the whole app, so macOS sees the app as one and not as
    // changed after it was signed (launcher/README.md: the first start)
    if (signIdentity && !has("codesign")) throw new Error(`--sign ${signIdentity}: codesign isn't here (it is only on macOS)`);
    if (signIdentity) signApp(l.root);
    else if (process.platform === "darwin" && has("codesign")) run("codesign", ["--force", "--sign", "-", "--timestamp=none", l.root]);
    else console.warn(`${relative(repoDir, l.root)}: not signed (codesign is only on macOS)`);
  }
  if (t.os === "linux") {
    writeFileSync(join(l.root, "librecorsa.desktop"), DESKTOP_ENTRY);
    cpSync(join(iconsDir, "icon.png"), join(l.root, "librecorsa.png"));
    chmodSync(l.binary, 0o755);
  }
  const made = archives ? pack(t, l) : [];
  console.log([relative(repoDir, l.root), ...made.map((f) => relative(repoDir, f))].join("\n  → "));
}
