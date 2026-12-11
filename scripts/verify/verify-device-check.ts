/**
 * Local device capability check (src/lib/device-check.ts): verifies tier classification, suggested presets,
 * Safari masking / Chromium 8 GB deviceMemory cap handling, Firefox WebGPU holdback, Windows dual-GPU hints,
 * software renderers, missing WebGL2/WASM, standalone VR and Xbox Edge.
 *
 *   npx tsx scripts/verify/verify-device-check.ts
 */
import { evaluateDevice, type DeviceProbe } from "../../src/lib/device-check";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(72)} ${detail}`);
  if (!ok) failed++;
}

function baseProbe(over: Partial<DeviceProbe> = {}): DeviceProbe {
  return {
    browser: {
      webgl2: true,
      wasm: true,
      worker: true,
      audio: true,
      storage: true,
      gamepad: true,
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/135.0.0.0 Safari/537.36",
    },
    browserFamily: "chromium",
    mobileClass: false,
    standaloneVr: false,
    windows: true,
    webgl2Context: true,
    gpuName: "NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0 ps_5_0",
    gpuClass: "ok",
    integrated: false,
    hasBcTextures: true,
    hasBptcTextures: true,
    hasMobileTextures: false,
    parallelShaderCompile: true,
    maxTextureSize: 16384,
    webgpu: true,
    webgpuHeldBack: false,
    cores: 16,
    deviceMemoryGb: 8,
    webhid: true,
    webxrVr: false,
    dpr: 1,
    ...over,
  };
}

// 1. Desktop RTX + WebGPU -> Ultra, RAM prints "8 GB+"
const ultra = evaluateDevice(baseProbe());
check(
  "Desktop discrete GPU with WebGPU classifies as ultra with 8 GB+ label",
  ultra.tier === "ultra" &&
    ultra.suggestedPreset === "Ultra" &&
    ultra.rows.some((r) => r.id === "cpu-ram" && r.value.includes("8 GB+")),
  `${ultra.tier} / ${ultra.suggestedPreset}`,
);

// 2. Desktop discrete GPU without WebGPU -> Recommended (High)
const rec = evaluateDevice(baseProbe({ webgpu: false }));
check(
  "Desktop discrete GPU without WebGPU classifies as recommended (High)",
  rec.tier === "recommended" && rec.suggestedPreset === "High",
  `${rec.tier} / ${rec.suggestedPreset}`,
);

// 3. Firefox with WebGPU held back -> Recommended (High) + Chrome/Edge tip
const ff = evaluateDevice(
  baseProbe({
    browserFamily: "firefox",
    parallelShaderCompile: false,
    webgpuHeldBack: true,
    webhid: false,
    deviceMemoryGb: null,
  }),
);
check(
  "Firefox WebGPU holdback stays on recommended High with browser tip",
  ff.tier === "recommended" &&
    ff.suggestedPreset === "High" &&
    ff.tips.some((t) => /Chrome or Edge/i.test(t)),
  `${ff.tier} / ${ff.suggestedPreset}`,
);

// 4. Intel UHD 620 on Windows -> Minimum (Low) + Windows dual-GPU tip
const uhd = evaluateDevice(
  baseProbe({
    gpuName: "Intel(R) UHD Graphics 620 Direct3D11",
    gpuClass: "weak",
    integrated: true,
    webgpu: false,
    cores: 8,
  }),
);
check(
  "Intel UHD 620 on Windows classifies as minimum (Low) with dual-GPU tip",
  uhd.tier === "minimum" &&
    uhd.suggestedPreset === "Low" &&
    uhd.tips.some((t) => /Windows Settings > System > Display > Graphics/i.test(t)),
  `${uhd.tier} / ${uhd.suggestedPreset}`,
);

// 5. CPU software renderer -> Unsupported + hardware acceleration tip
const sw = evaluateDevice(
  baseProbe({
    gpuName: "Google SwiftShader",
    gpuClass: "software",
    webgpu: false,
  }),
);
check(
  "SwiftShader software renderer classifies as unsupported with accel tip",
  sw.tier === "unsupported" &&
    sw.suggestedPreset === null &&
    sw.tips.some((t) => /graphics acceleration/i.test(t)),
  `${sw.tier} / ${sw.headline}`,
);

// 6. WebAssembly disabled (Edge Enhanced Security) -> Unsupported + Edge tip
const noWasm = evaluateDevice(
  baseProbe({
    browser: { ...baseProbe().browser, wasm: false },
  }),
);
check(
  "Disabled WebAssembly classifies as unsupported with Edge exception tip",
  noWasm.tier === "unsupported" && noWasm.tips.some((t) => /Enhanced Security/i.test(t)),
  noWasm.headline,
);

// 7. Apple Silicon Safari (masked "Apple GPU", hidden RAM, WebGPU on) -> Ultra
const safariMac = evaluateDevice(
  baseProbe({
    browserFamily: "safari",
    windows: false,
    gpuName: "Apple GPU",
    gpuClass: "unknown",
    integrated: false,
    deviceMemoryGb: null,
    webhid: false,
    webgpu: true,
    cores: 10,
  }),
);
check(
  "Apple Silicon Mac on Safari is not downgraded by masked GPU/RAM",
  safariMac.tier === "ultra" &&
    safariMac.tips.some((t) => /hides the exact GPU model and RAM/i.test(t)),
  `${safariMac.tier} / ${safariMac.suggestedPreset}`,
);

// 8. Modern mobile phone (ETC2/ASTC, 6-8 GB / hidden RAM) -> Recommended (Medium)
const phone = evaluateDevice(
  baseProbe({
    browserFamily: "safari",
    mobileClass: true,
    windows: false,
    gpuName: "Apple GPU",
    gpuClass: "unknown",
    hasBcTextures: false,
    hasBptcTextures: false,
    hasMobileTextures: true,
    webgpu: false,
    webhid: false,
    cores: 6,
    deviceMemoryGb: null,
  }),
);
check(
  "Modern mobile phone with ETC2/ASTC classifies as recommended mobile Medium",
  phone.tier === "recommended" && phone.platform === "mobile" && phone.suggestedPreset === "Medium",
  `${phone.tier} / ${phone.suggestedPreset}`,
);

// 9. Low-RAM Android phone (3 GB) -> Minimum mobile Low + 30 fps tip
const lowPhone = evaluateDevice(
  baseProbe({
    mobileClass: true,
    windows: false,
    gpuName: "Adreno (TM) 610",
    gpuClass: "ok",
    hasBcTextures: false,
    hasBptcTextures: false,
    hasMobileTextures: true,
    webgpu: false,
    webhid: false,
    cores: 8,
    deviceMemoryGb: 2,
  }),
);
check(
  "Low-RAM Android phone (<4 GB) classifies as minimum mobile with 30 fps tip",
  lowPhone.tier === "minimum" &&
    lowPhone.suggestedPreset === "Low" &&
    lowPhone.tips.some((t) => /30 fps/i.test(t)),
  `${lowPhone.tier} / ${lowPhone.suggestedPreset}`,
);

// 10. Standalone VR headset (Quest 3) -> VR platform, Medium
const quest = evaluateDevice(
  baseProbe({
    browser: {
      ...baseProbe().browser,
      userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 OculusBrowser/35.0 Quest 3",
    },
    mobileClass: true,
    standaloneVr: true,
    windows: false,
    gpuName: "Adreno (TM) 740",
    hasMobileTextures: true,
    webgpu: false,
    webxrVr: true,
    cores: 8,
    deviceMemoryGb: 8,
  }),
);
check(
  "Meta Quest 3 classifies as standalone VR (Medium)",
  quest.platform === "vr" && quest.tier === "recommended" && quest.suggestedPreset === "Medium",
  `${quest.platform} / ${quest.tier}`,
);

// 11. Xbox Edge with hardware WebGL2 -> xbox platform, Medium
const xbox = evaluateDevice(
  baseProbe({
    browser: {
      ...baseProbe().browser,
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; Xbox; Xbox Series X) AppleWebKit/537.36 Edg/135.0",
    },
    webgpu: false,
  }),
);
check(
  "Xbox Series X Edge classifies as xbox console (Medium)",
  xbox.platform === "xbox" && xbox.suggestedPreset === "Medium",
  `${xbox.platform} / ${xbox.tier}`,
);

// 12. Xbox Series S Edge 150 (reduced UA + Microsoft Basic Render Driver / WARP) -> unsupported with Xbox tip
const xboxWarp = evaluateDevice(
  baseProbe({
    browser: {
      ...baseProbe().browser,
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36 Edg/150.0.0.0",
      xbox: true,
    },
    gpuName: "Microsoft, Microsoft Basic Render Driver (0x0000008C) Direct3D11 vs_5_0 ps_5_0, D3D11",
    gpuClass: "software",
    webgpu: false,
  }),
);
check(
  "Xbox Series S Edge on WARP classifies as unsupported with Xbox software-renderer note",
  xboxWarp.platform === "xbox" &&
    xboxWarp.tier === "unsupported" &&
    xboxWarp.suggestedPreset === null &&
    /Xbox Edge/i.test(xboxWarp.headline) &&
    xboxWarp.tips.some((t) => /WARP/i.test(t)),
  `${xboxWarp.platform} / ${xboxWarp.tier} / ${xboxWarp.headline}`,
);

if (failed > 0) {
  console.error(`\n${failed} check(s) failed.`);
  process.exit(1);
}
console.log("\nAll device check verification tests passed.");
