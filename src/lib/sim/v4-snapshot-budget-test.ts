/**
 * V4's flashback ring fits its memory budget (npx tsx src/lib/sim/v4-snapshot-budget-test.ts): the full 140 slots
 * where they fit, else the 60 one-second slots and as many 15 s ones as the budget holds, half the budget on a phone
 * or a 4 GB device, one constant for the budget (v4-snapshot-budget.ts).
 */
import { V4_SNAPSHOT_BUDGET_MIB, v4SnapshotBudgetMib, v4SnapshotKib, v4SnapshotSlots } from "./v4-snapshot-budget";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (ok) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `: ${detail}` : ""}`);
  }
}

const desktop = v4SnapshotBudgetMib({ deviceMemoryGb: 8, phone: false });
const unknown = v4SnapshotBudgetMib({ deviceMemoryGb: null, phone: false });
const fourGb = v4SnapshotBudgetMib({ deviceMemoryGb: 4, phone: false });
const phone = v4SnapshotBudgetMib({ deviceMemoryGb: 8, phone: true });
check("the budget is the one constant on a desktop (64 MiB), memory unreported too", desktop === V4_SNAPSHOT_BUDGET_MIB && V4_SNAPSHOT_BUDGET_MIB === 64 && unknown === 64);
check("half on a 4 GB device or a phone (32 MiB)", fourGb === 32 && phone === 32, `${fourGb} ${phone}`);

// The measured bytes (3073159fc, st): 260 KiB at 5 cars, 432 at 10, 737 at 20
check("bytes per snapshot as measured: 5 cars 260 KiB, 10 432, 20 737", v4SnapshotKib(5) === 260 && v4SnapshotKib(10) === 432 && v4SnapshotKib(20) === 737, `${v4SnapshotKib(5)} ${v4SnapshotKib(10)} ${v4SnapshotKib(20)}`);

const s5 = v4SnapshotSlots(5, desktop);
const s10 = v4SnapshotSlots(10, desktop);
const s20 = v4SnapshotSlots(20, desktop);
check("desktop, 5 and 10 cars: the full 140 (35.5 / 59 MiB fit)", s5 === 140 && s10 === 140, `${s5} ${s10}`);
check("desktop, 20 cars: 60 + 28 = 88 slots (60 s at 1 s, then 7 minutes at 15 s)", s20 === 88, String(s20));
check("…and those fit the budget", (s20 * v4SnapshotKib(20)) / 1024 <= 64, String((s20 * v4SnapshotKib(20)) / 1024));
const p10 = v4SnapshotSlots(10, phone);
const p20 = v4SnapshotSlots(20, phone);
check("phone, 10 cars: the 15 s tier cut to fit 32 MiB (75 slots)", p10 === 75 && (p10 * v4SnapshotKib(10)) / 1024 <= 32, String(p10));
check("phone, 20 cars: never fewer than the 60 one-second slots", p20 === 60, String(p20));
check("a single car: the full ring", v4SnapshotSlots(1, phone) === 140);

console.log(failures === 0 ? `All ${checks} V4 snapshot budget checks passed.` : `${failures} of ${checks} checks failed.`);
if (failures > 0) process.exitCode = 1;
