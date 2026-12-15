// Prints HID PID layouts and reports built by the game's WebHID driver (src/lib/input/webhid-ffb.ts) for a set of
// wheel descriptors, with the descriptors, for tests/hid_pid_ts.rs. Run from the repository root:
//   node --experimental-transform-types crates/lc-input/tests/ts/dump-hid-pid.mjs [root]
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { registerTsHooks } from "./load-ts.mjs";

const root = resolve(process.argv[2] ?? ".");
registerTsHooks(root);
const ffb = await import(pathToFileURL(join(root, "src/lib/input/webhid-ffb.ts")).href);
const { PID, ordinalUsage, parsePidLayout, buildReport, buildSetEffectReport, forceToRaw, selectorValue, GENERIC_PID_PROFILE } = ffb;

const pid = (id) => (0x0f << 16) | id;
const X = (0x01 << 16) | 0x30;
const Y = (0x01 << 16) | 0x31;
const variable = (usages, reportSize, reportCount, logicalMinimum, logicalMaximum) => ({
  usages, reportSize, reportCount, logicalMinimum, logicalMaximum, isArray: false, isConstant: false,
});
const selector = (usages, extra = {}) => ({
  usages, reportSize: 8, reportCount: 1, logicalMinimum: 1, logicalMaximum: usages.length, isArray: true, isConstant: false, ...extra,
});
const padding = (bits) => ({ usages: [], reportSize: 1, reportCount: bits, isArray: false, isConstant: true });
const ET_LIST = [pid(0x26), pid(0x27), pid(0x30)];
const OP_LIST = [pid(0x79), pid(0x7a), pid(0x7b)];
const DC_LIST = [pid(0x97), pid(0x98), pid(0x99), pid(0x9a), pid(0x9b), pid(0x9c)];
const BL_LIST = [pid(0x8c), pid(0x8d), pid(0x8e)];

function generic(o = {}) {
  const index = o.index ?? variable([pid(0x22)], 8, 1, 1, 40);
  const outputReports = [
    {
      reportId: 1,
      items: o.setEffect ?? [
        index, selector(ET_LIST), o.duration ?? variable([pid(0x50)], 16, 1, 0, 32767), variable([pid(0x54)], 16, 1, 0, 32767),
        variable([pid(0x51)], 16, 1, 0, 32767), variable([pid(0x52)], 8, 1, 0, 255), variable([pid(0x53)], 8, 1, 0, 255),
        variable([X, Y], 1, 2, 0, 1), variable([pid(0x56)], 1, 1, 0, 1), padding(5),
        variable([ordinalUsage(1), ordinalUsage(2)], 8, 2, 0, 255), variable([pid(0xa7)], 16, 1, 0, 32767),
      ],
    },
    { reportId: 5, items: [index, o.magnitude ?? variable([pid(0x70)], 16, 1, -10000, 10000)] },
    {
      reportId: 6,
      items: [index, variable([pid(0x70)], 16, 1, 0, 10000), variable([pid(0x6f)], 16, 1, -10000, 10000), variable([pid(0x71)], 8, 1, 0, 255), variable([pid(0x72)], 16, 1, 0, 32767)],
    },
    { reportId: 10, items: [index, selector(OP_LIST), variable([pid(0x7c)], 8, 1, 0, 255)] },
    { reportId: 11, items: [index] },
    { reportId: 12, items: o.deviceControl ?? [selector(DC_LIST)] },
    { reportId: 13, items: [variable([pid(0x7e)], 8, 1, 0, 255)] },
  ];
  const featureReports = o.noCreateNewEffect
    ? []
    : [
        { reportId: 17, items: [selector(ET_LIST), variable([pid(0xac)], 16, 1, 0, 511)] },
        { reportId: 18, items: [index, selector(BL_LIST), variable([pid(0xad)], 16, 1, 0, 65535)] },
      ];
  const body = { outputReports, featureReports };
  return [
    { usagePage: 0x01, usage: 0x04, inputReports: [{ reportId: 2, items: [variable([X], 16, 1, 0, 65535)] }] },
    o.nested
      ? { usagePage: 0x0f, usage: 0x92, children: [{ usagePage: 0x0f, usage: 0x21, ...body }] }
      : { usagePage: 0x0f, usage: 0x92, ...body },
  ];
}

const cases = {
  generic: generic(),
  nested: generic({ nested: true }),
  unsignedMagnitude: generic({ magnitude: variable([pid(0x70)], 8, 1, 0, -1) }),
  bigMagnitude: generic({ magnitude: variable([pid(0x70)], 16, 1, -32768, 32767), index: variable([pid(0x22)], 8, 1, 0, 39) }),
  // MOZA-style: one 1-bit flag per Device Control command and a 0..0 range on 1-bit flags, 16-bit ordinal directions
  flags: generic({
    deviceControl: [variable([pid(0x97), pid(0x98), pid(0x99), pid(0x9a), pid(0x9b), pid(0x9c)], 1, 6, 0, 0), padding(2)],
    setEffect: [
      variable([pid(0x22)], 8, 1, 1, 40), selector(ET_LIST), variable([pid(0x50)], 16, 1, 0, 32767), variable([pid(0x52)], 8, 1, 0, 255),
      variable([pid(0x53)], 8, 1, 0, 255), variable([X], 1, 1, 0, 0), variable([pid(0x56)], 1, 1, 0, 0), padding(6),
      variable([ordinalUsage(1)], 16, 1, 0, 35999),
    ],
  }),
  // A scalar Direction (0x57) next to ordinal axes, X named twice (flag and direction), a usage range
  scalarDirection: generic({
    setEffect: [
      variable([pid(0x22)], 8, 1, 1, 40),
      { usageMinimum: pid(0x26), usageMaximum: pid(0x28), isRange: true, reportSize: 8, reportCount: 1, logicalMinimum: 1, logicalMaximum: 3, isArray: true, isConstant: false },
      variable([pid(0x50)], 8, 1, 0, 200), variable([pid(0x52)], 8, 1, 0, 100), variable([pid(0x53)], 4, 1, 0, 15), padding(4),
      variable([X, Y], 1, 2, 0, 1), variable([pid(0x55)], 1, 1, 0, 1), variable([pid(0x56)], 1, 1, 0, 1), padding(4),
      variable([pid(0x57)], 8, 1, 0, 255), variable([X, ordinalUsage(1), ordinalUsage(2)], 16, 3, -18000, 18000),
    ],
  }),
  noCreate: generic({ noCreateNewEffect: true }),
};

const fieldList = (l) => l.fieldList.map((f) => [f.usage, f.bitOffset, f.bitSize, f.min, f.max, f.usages ?? null]);
const summary = (l) => (l ? { reportId: l.reportId, bitLength: l.bitLength, fieldList: fieldList(l) } : null);
const report = (r) => [r.reportId, Array.from(r.data)];
const FORCES = [-1.5, -1, -0.5, -0.0001, 0, 0.0001, 0.25, 1 / 3, 1, 1.5];
const DC = [PID.DC_ENABLE_ACTUATORS, PID.DC_DISABLE_ACTUATORS, PID.DC_STOP_ALL_EFFECTS, PID.DC_DEVICE_RESET, PID.DC_DEVICE_PAUSE, PID.DC_DEVICE_CONTINUE];

const out = [];
for (const [name, collections] of Object.entries(cases)) {
  const l = parsePidLayout(collections, "descriptor");
  if (!l) {
    out.push({ name, collections, layout: null });
    continue;
  }
  const mag = l.constantForce.fields[PID.MAGNITUDE];
  const op = l.effectOperation.fields[PID.EFFECT_OPERATION];
  const loops = l.effectOperation.fields[PID.LOOP_COUNT];
  const reports = {
    setEffect: l.setEffect ? [0, 1, 2, 40].map((b) => report(buildSetEffectReport(l.setEffect, b, PID.ET_CONSTANT_FORCE, GENERIC_PID_PROFILE))) : null,
    force: FORCES.map((f) => [f, forceToRaw(mag, f), report(buildReport(l.constantForce, { [PID.EFFECT_BLOCK_INDEX]: 3, [PID.MAGNITUDE]: forceToRaw(mag, f) }))]),
    start: report(buildReport(l.effectOperation, {
      [PID.EFFECT_BLOCK_INDEX]: 3, [PID.EFFECT_OPERATION]: selectorValue(op, PID.OP_EFFECT_START), [PID.LOOP_COUNT]: loops ? Math.min(255, loops.max) : 0,
    })),
    deviceControl: DC.map((u) => {
      const rep = l.deviceControl;
      if (!rep) return null;
      const f = rep.fields[PID.DEVICE_CONTROL];
      if (f) {
        const v = selectorValue(f, u);
        return v === null ? null : report(buildReport(rep, { [PID.DEVICE_CONTROL]: v }));
      }
      return u in rep.fields ? report(buildReport(rep, { [u]: 1 })) : null;
    }),
    gain: l.deviceGain ? report(buildReport(l.deviceGain, { [PID.DEVICE_GAIN]: l.deviceGain.fields[PID.DEVICE_GAIN].max })) : null,
    create: l.createNewEffect
      ? report(buildReport(l.createNewEffect, { [PID.EFFECT_TYPE]: selectorValue(l.createNewEffect.fields[PID.EFFECT_TYPE], PID.ET_CONSTANT_FORCE), [PID.BYTE_COUNT]: 0 }))
      : null,
  };
  const layout = Object.fromEntries(
    ["constantForce", "effectOperation", "setEffect", "setCondition", "deviceControl", "deviceGain", "blockFree", "createNewEffect", "blockLoad", "pool"].map((k) => [k, summary(l[k])])
  );
  out.push({ name, collections, layout, reports });
}
process.stdout.write(JSON.stringify(out));
