/**
 * Headless checks of the notification store (src/components/ui/notifications.ts) on a clock of its own:
 * - a shown-once message (`when: "shown"`) that marked its key as it showed and was parked since (a drive, an urgent
 *   message) comes back afterwards, and is not ended as stale by its own mark;
 * - a waiting shown-once message whose key a twin or another tab marked meanwhile is still dropped as stale;
 * - a held slot's timer holds, and runs out once the hold is let go (the stack lets go when its list empties).
 *
 *   node scripts/verify/run-verify.mjs notifications
 */
import { createNotificationStore, markOnceSeen, onceSeen, type DismissReason, type NotificationClock } from "../../src/components/ui/notifications";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(72)} ${detail}`);
  if (!ok) failures.push(name);
};

/** A clock the test moves by hand: its timers run as `advance` passes them */
function manualClock(): NotificationClock & { advance(ms: number): void } {
  let now = 0;
  let next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    setTimeout(fn, ms) {
      const id = next++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout(h) {
      timers.delete(h as number);
    },
    hidden: () => false,
    onHiddenChange: () => () => {},
    advance(ms) {
      const end = now + ms;
      for (;;) {
        let due: [number, { at: number; fn: () => void }] | null = null;
        for (const e of timers) if (e[1].at <= end && (!due || e[1].at < due[1].at)) due = e;
        if (!due) break;
        timers.delete(due[0]);
        now = Math.max(now, due[1].at);
        due[1].fn();
      }
      now = end;
    },
  };
}

/** Lets the store's queued onDismiss callbacks run */
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

/** A key no other check (nor an earlier run in this process) has marked: the store's session memory is module-wide */
let keys = 0;
const freshKey = (name: string) => `lc-verify-notifications:${name}:${Date.now()}:${++keys}`;

async function main() {
  // 1. Parked by a drive, a shown-once message that marked itself comes back after it
  {
    const clock = manualClock();
    const store = createNotificationStore({ clock });
    store.attach("top");
    const key = freshKey("parked-drive");
    const reasons: DismissReason[] = [];
    // Not allowed while driving (driving: false), so quiet parks it
    const id = store.notify({ title: "A tip", once: { key, when: "shown" }, driving: false, duration: 5000, onDismiss: (r) => reasons.push(r) });
    check("shown-once tip shows at once", id !== null && store.get(id)?.status === "shown");
    check("its key is marked as it shows", onceSeen(key));
    clock.advance(1000);
    store.setQuiet(true);
    await flush();
    check("the drive parks it (waiting, not ended)", id !== null && store.get(id)?.status === "waiting", `reasons: ${reasons.join(",") || "none"}`);
    clock.advance(20000);
    store.setQuiet(false);
    await flush();
    check("after the drive it shows again", id !== null && store.get(id)?.status === "shown", `reasons: ${reasons.join(",") || "none"}`);
    check("it was never ended as stale", !reasons.includes("stale"));
    clock.advance(6000);
    await flush();
    check("then it runs out by its own timer", id !== null && store.get(id) === null && reasons.join(",") === "timeout", `reasons: ${reasons.join(",")}`);
    // Marked: it is not offered again
    check("a later notify of the same key is dropped", store.notify({ title: "A tip", once: { key, when: "shown" } }) === null);
  }

  // 2. Displaced by an urgent prompt in a one-at-a-time slot, it comes back once the urgent one is answered
  {
    const clock = manualClock();
    const store = createNotificationStore({ clock });
    store.attach("bottom");
    const key = freshKey("parked-urgent");
    const reasons: DismissReason[] = [];
    const id = store.notify({ slot: "bottom", title: "A hint", once: { key, when: "shown" }, onDismiss: (r) => reasons.push(r) });
    check("shown-once prompt shows", id !== null && store.get(id)?.status === "shown" && onceSeen(key));
    const urgent = store.notify({ slot: "bottom", title: "Controller lost", priority: "urgent" });
    await flush();
    check("an urgent prompt parks it", id !== null && store.get(id)?.status === "waiting", `reasons: ${reasons.join(",") || "none"}`);
    if (urgent) store.dismiss(urgent, "user");
    await flush();
    check("it comes back after the urgent one", id !== null && store.get(id)?.status === "shown" && !reasons.includes("stale"), `reasons: ${reasons.join(",") || "none"}`);
  }

  // 3. A twin (another tab) marking the key while it waits its turn, never seen here, still drops it
  {
    const clock = manualClock();
    const store = createNotificationStore({ clock });
    store.attach("bottom");
    const key = freshKey("twin");
    const reasons: DismissReason[] = [];
    // The prompt slot shows one at a time: the tip queues behind the prompt up now, unseen and unmarked
    const first = store.notify({ slot: "bottom", title: "Pair your wheel" });
    const id = store.notify({ slot: "bottom", title: "A tip", once: { key, when: "shown" }, onDismiss: (r) => reasons.push(r) });
    check("queued behind another prompt, it waits unmarked", id !== null && store.get(id)?.status === "waiting" && !onceSeen(key));
    markOnceSeen(key);
    if (first) store.dismiss(first, "user");
    await flush();
    check("seen elsewhere meanwhile, it is dropped as stale", id !== null && store.get(id) === null && reasons.join(",") === "stale", `reasons: ${reasons.join(",") || "none"}`);
  }

  // 4. A hold keeps the timer; letting go runs it out (with RESUME_MIN_MS at least)
  {
    const clock = manualClock();
    const store = createNotificationStore({ clock });
    store.attach("top");
    const reasons: DismissReason[] = [];
    const id = store.notify({ title: "Saved", duration: 3000, onDismiss: (r) => reasons.push(r) });
    clock.advance(1000);
    const release = store.hold("top");
    clock.advance(60000);
    await flush();
    check("held, it stays however long", id !== null && store.get(id)?.status === "shown" && reasons.length === 0);
    release();
    clock.advance(2100);
    await flush();
    check("let go, it runs out", id !== null && store.get(id) === null && reasons.join(",") === "timeout", `reasons: ${reasons.join(",") || "none"}`);
    // A second release (a stack's cleanup run twice) lets go of nothing more
    release();
    const later = store.notify({ title: "Saved again", duration: 3000 });
    clock.advance(4000);
    await flush();
    check("a later message is not held by the old hold", later !== null && store.get(later) === null);
  }

  if (failures.length) {
    console.error(`\n${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll notification store checks passed");
}
void main();
