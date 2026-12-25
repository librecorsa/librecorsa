/**
 * Which sim backend this page runs: the native sidecar (lc-desktop), the threaded WASM build or the single-threaded
 * one. The same inputs always give the same answer.
 *
 * 1. An override (`?sim=` or a setting) names a backend: it is taken if it can run here, else the next one down,
 *    with the reason.
 * 2. Served from lc-desktop's pinned address (127.0.0.1:47826 or localhost:47826), or told to: the sidecar, when its
 *    hello answers with this build's ABI. When it doesn't, WASM, with the reason.
 * 3. WASM: the threaded build where it can run (cross-origin isolated, SharedArrayBuffer, Atomics, SIMD128, threads),
 *    else the single-threaded one, with what was missing.
 *
 * No DOM: the location, the capabilities and the probe come in through `env` (each defaults to this context's own).
 */
import { BACKEND_MODE } from "./abi";
import { SIDECAR_PORT, SIDECAR_URL, probeSidecar, type SidecarProbe } from "./sidecar-transport";
import { detectWasmCapabilities, missingForMt, type WasmCapabilities } from "./wasm-loader";

export type SimBackend = "native-sidecar" | "wasm-mt" | "wasm-st";

export interface SimBackendEnv {
  /** The page's address: a URL string or `{ hostname, port }` (`globalThis.location` unless given) */
  location?: string | { hostname: string; port: string };
  /** A backend asked for by name; null or undefined: choose */
  override?: SimBackend | null;
  /** The sidecar's socket (SIDECAR_URL unless given) */
  sidecarUrl?: string;
  /** Asks the sidecar for its hello (`probeSidecar` unless given) */
  probeSidecar?: (url: string) => Promise<SidecarProbe>;
  /** What WASM can do here (`detectWasmCapabilities()` unless given) */
  capabilities?: WasmCapabilities;
}

export interface SimBackendChoice {
  backend: SimBackend;
  /** `HudFrame.backend_mode` for it */
  backendMode: number;
  /** Set when the chosen backend is the sidecar */
  sidecarUrl?: string;
  /** Why a backend asked for, or a better one, isn't the one chosen */
  fallbackReason?: string;
  capabilities: WasmCapabilities;
}

/** Served by lc-desktop: its pinned loopback address */
export function isDesktopShell(location: SimBackendEnv["location"]): boolean {
  const at = parseLocation(location);
  return at !== null && (at.hostname === "127.0.0.1" || at.hostname === "localhost") && at.port === String(SIDECAR_PORT);
}

function parseLocation(location: SimBackendEnv["location"]): { hostname: string; port: string } | null {
  if (!location) return null;
  if (typeof location !== "string") return { hostname: location.hostname.toLowerCase(), port: String(location.port) };
  try {
    const u = new URL(location);
    return { hostname: u.hostname.toLowerCase(), port: u.port };
  } catch {
    return null;
  }
}

function ownLocation(): SimBackendEnv["location"] {
  const loc = (globalThis as { location?: { hostname?: string; port?: string } }).location;
  return loc && typeof loc.hostname === "string" ? { hostname: loc.hostname, port: loc.port ?? "" } : undefined;
}

const MODE: Record<SimBackend, number> = {
  "native-sidecar": BACKEND_MODE.NATIVE_SIDECAR,
  "wasm-mt": BACKEND_MODE.WASM_MT,
  "wasm-st": BACKEND_MODE.WASM_ST,
};

export async function selectSimBackend(env: SimBackendEnv = {}): Promise<SimBackendChoice> {
  const capabilities = env.capabilities ?? detectWasmCapabilities();
  const location = env.location ?? ownLocation();
  const override = env.override ?? null;
  const reasons: string[] = [];
  const choose = (backend: SimBackend, extra?: { sidecarUrl?: string }): SimBackendChoice => ({
    backend,
    backendMode: MODE[backend],
    ...extra,
    ...(reasons.length ? { fallbackReason: reasons.join("; ") } : {}),
    capabilities,
  });

  const wantSidecar = override === "native-sidecar" || (override === null && isDesktopShell(location));
  if (wantSidecar) {
    const url = env.sidecarUrl ?? SIDECAR_URL;
    let probe: SidecarProbe;
    try {
      probe = await (env.probeSidecar ?? ((u: string) => probeSidecar(u)))(url);
    } catch (err) {
      probe = { ok: false, reason: err instanceof Error ? err.message : String(err) };
    }
    if (probe.ok) return choose("native-sidecar", { sidecarUrl: url });
    reasons.push(`native sidecar unavailable: ${probe.reason}`);
  }

  if (override === "wasm-st") return choose("wasm-st");
  if (capabilities.mtCapable) return choose("wasm-mt");
  // The single-threaded build: say what kept the threaded one out
  reasons.push(`threaded WASM unavailable: ${missingForMt(capabilities).join(", ")}`);
  return choose("wasm-st");
}
