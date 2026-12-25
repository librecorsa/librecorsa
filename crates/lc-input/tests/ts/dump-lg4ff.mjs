// Prints the classic Logitech (lg4ff) commands the game's WebHID driver (src/lib/input/webhid-ffb.ts) sends through
// a fake wheel: connect-time set-up for several rotations, one force per fresh session, and teardown, for
// tests/lg4ff_ts.rs. Run from the repository root:
//   node --experimental-transform-types crates/lc-input/tests/ts/dump-lg4ff.mjs [root]
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { registerTsHooks } from "./load-ts.mjs";

const root = resolve(process.argv[2] ?? ".");
registerTsHooks(root);
const ffb = await import(pathToFileURL(join(root, "src/lib/input/webhid-ffb.ts")).href);
const { setupLogitechClassicDevice, teardownLogitechClassicSession } = ffb;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function fakeWheel() {
  const sent = [];
  const device = {
    opened: false,
    vendorId: 0x046d,
    productId: 0xc24f,
    productName: "G29",
    collections: [{ usagePage: 0x01, usage: 0x04, outputReports: [{ reportId: 0, items: [{ reportSize: 8, reportCount: 7 }] }] }],
    async open() { this.opened = true; },
    async close() { this.opened = false; },
    async sendReport(id, data) { sent.push([id, Array.from(data)]); },
    async sendFeatureReport() {},
    async receiveFeatureReport() { return new DataView(new ArrayBuffer(0)); },
  };
  return { device, sent };
}
const model = { name: "G29", revLeds: true };

const setups = [];
for (const rotationDeg of [null, 40, 39, 540, 899.6, 900, 901, 1080]) {
  const { device, sent } = fakeWheel();
  const r = await setupLogitechClassicDevice(device, model, { rotationDeg });
  if (!r.ok) throw new Error(r.message);
  const setup = sent.splice(0);
  await teardownLogitechClassicSession(r.session);
  setups.push({ rotationDeg, setup, teardown: sent.splice(0) });
}

const forces = [];
for (let i = -40; i <= 40; i++) {
  const force = i / 40 + (i % 3) * 0.0017;
  for (const f of [force, i === 0 ? Number.NaN : force * 1.5]) {
    const { device, sent } = fakeWheel();
    const r = await setupLogitechClassicDevice(device, model, {});
    sent.splice(0);
    // setForce takes a PID magnitude along +X; the game's force (+ = right) goes out negated, as on every other path
    r.session.writer.setForce(-f, true);
    await sleep(2);
    forces.push({ force: Number.isFinite(f) ? f : null, sent: sent.splice(0) });
    r.session.writer.kill();
  }
}
process.stdout.write(JSON.stringify({ setups, forces }));
