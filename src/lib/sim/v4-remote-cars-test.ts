/**
 * Online, the other players' cars as V4 takes them (npx tsx src/lib/sim/v4-remote-cars-test.ts, v4-remote-cars.ts):
 * the feed's layout as crates/lc-ai `world/remote.rs` reads it (tag, pose, forward, velocity, yaw rate on the wire's
 * sign, the model's contact box and mass, the pose's age), each car keeping its slot while it stays (V4's incident car
 * 32 + k), a pose that isn't finite left out, the session input's guard and its call, the sidecar told it lacks it, and
 * `touchOtherPlayers` filling the feed for solid cars instead of pushing the TS car.
 */
import * as THREE from "three";
import { remoteContactBox, remoteContactMass } from "./ai-opponents";
import type { InterpolatedPeerState } from "./multiplayer-sync";
import { touchOtherPlayers, type OnlineContactFrame } from "./online-contacts";
import type { SimulatorCar } from "./simulator-car";
import { applySessionInput, REMOTE_FEED_LEN, sessionInputOf, V4_SESSION_INPUT_TYPES } from "./transport/session-inputs";
import { MAX_REMOTE_CARS, REMOTE_CAR_FLOATS, REMOTE_FEED_FLOATS, REMOTE_INCIDENT_BASE, V4RemoteFeed } from "./v4-remote-cars";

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
const near = (a: number, b: number, tol = 1e-5): boolean => Math.abs(a - b) <= tol;

const peer = (id: string, x: number, z: number, yawDeg = 0, extra: Partial<InterpolatedPeerState> = {}): InterpolatedPeerState => ({
  peerId: id,
  driverCode: id.slice(0, 3).toUpperCase(),
  teamColorHex: "#ffffff",
  vehicle: "amg-gt3",
  position: new THREE.Vector3(x, 1.25, z),
  quaternion: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), (yawDeg * Math.PI) / 180),
  linearVelocity: new THREE.Vector3(3, 0.5, 40),
  steerAngle: 0,
  wheelRPMs: [0, 0, 0, 0],
  throttle: 1,
  brake: 0,
  trackS: 100,
  speedKmh: 144,
  isAiPeer: false,
  yawRateRadS: 0.2,
  contactReady: true,
  ...extra,
});
const slotOf = (f: Float32Array, k: number) => f.subarray(k * REMOTE_CAR_FLOATS, (k + 1) * REMOTE_CAR_FLOATS);

// 1. Layout: 19 × 16 = 304, as the transport and the sim read it; one car's numbers
{
  check("1. the feed is 19 cars of 16 numbers, the transport's length", MAX_REMOTE_CARS === 19 && REMOTE_CAR_FLOATS === 16 && REMOTE_FEED_FLOATS === 304 && REMOTE_FEED_LEN === 304 && REMOTE_INCIDENT_BASE === 32);
  const feed = new V4RemoteFeed();
  feed.begin();
  const ok = feed.add(peer("anna", 10, -20, 90), 0.012);
  const f = feed.end();
  const s = slotOf(f, 0);
  const box = remoteContactBox("amg-gt3");
  const [m, iz] = remoteContactMass("amg-gt3");
  check("1. a car goes into slot 0 with a tag of its own", ok && feed.count === 1 && s[0] >= 1 && feed.peerAt(0) === "anna");
  check("1. its pose and velocity as drawn", s[1] === 10 && near(s[2], 1.25) && s[3] === -20 && s[6] === 3 && near(s[7], 0.5) && s[8] === 40);
  // (yaw 90° about +y turns a car's +z forward to +x)
  check("1. its forward from its quaternion (90°: +x)", near(s[4], 1) && near(s[5], 0), `${s[4]} ${s[5]}`);
  check("1. its yaw rate on the wire's sign (+ right), as TS contact reads it negated", near(s[9], 0.2));
  check("1. its model's contact box and mass", near(s[10], box.halfLengthM) && near(s[11], box.halfWidthM) && near(s[12], box.centreAheadM) && near(s[13], m, 1e-2) && near(s[14], iz, 1e-1));
  check("1. the pose's age", near(s[15], 0.012));
  check("1. the other slots empty (tag 0)", Array.from({ length: MAX_REMOTE_CARS - 1 }, (_, i) => slotOf(f, i + 1)[0]).every((t) => t === 0));
}

// 2. Slots and tags: kept while a car stays; a car gone frees its slot; a newcomer gets a new tag
{
  const feed = new V4RemoteFeed();
  feed.begin();
  feed.add(peer("a", 0, 0), 0);
  feed.add(peer("b", 0, 10), 0);
  feed.add(peer("c", 0, 20), 0);
  const tagB = feed.end()[1 * REMOTE_CAR_FLOATS];
  // Next frame: a is gone, c comes before b
  feed.begin();
  feed.add(peer("c", 0, 21), 0);
  feed.add(peer("b", 0, 11), 0);
  feed.end();
  check("2. each car stays in its slot whatever the order", feed.peerAt(1) === "b" && feed.peerAt(2) === "c" && feed.peerAt(0) === null);
  check("2. and keeps its tag", feed.feed[1 * REMOTE_CAR_FLOATS] === tagB && feed.feed[0] === 0);
  feed.begin();
  feed.add(peer("b", 0, 12), 0);
  feed.add(peer("c", 0, 22), 0);
  feed.add(peer("d", 0, 30), 0);
  const f = feed.end();
  const tags = [0, 1, 2].map((k) => f[k * REMOTE_CAR_FLOATS]);
  check("2. a newcomer takes the free slot with a tag never used", feed.peerAt(0) === "d" && new Set(tags).size === 3 && tags.every((t) => t >= 1));
  feed.begin();
  check("2. a car twice in a frame goes in once", feed.add(peer("b", 0, 0), 0) && !feed.add(peer("b", 1, 0), 0) && feed.count === 1);
  feed.end();
  // 20 cars: the 20th has no slot
  feed.begin();
  let added = 0;
  for (let i = 0; i < 20; i++) if (feed.add(peer(`p${i}`, i * 10, 0), 0)) added++;
  feed.end();
  check("2. at most 19 cars", added === 19 && feed.count === 19);
  feed.reset();
  check("2. reset: empty, every car forgotten", feed.count === 0 && feed.peerAt(0) === null && feed.feed.every((v) => v === 0));
  check("2. no car outside begin/end", !feed.add(peer("late", 0, 0), 0));
}

// 3. A pose that isn't finite is left out
{
  const feed = new V4RemoteFeed();
  feed.begin();
  const badPos = feed.add(peer("x", NaN, 0), 0);
  const badVel = feed.add(peer("y", 0, 0, 0, { linearVelocity: new THREE.Vector3(0, 0, Infinity) }), 0);
  const badAge = feed.add(peer("z", 0, 0), NaN);
  const flat = feed.add(peer("w", 0, 0, 0, { quaternion: new THREE.Quaternion(0.7071068, 0, 0, 0.7071068) }), 0);
  feed.end();
  check("3. a position, velocity or age not finite, or a car on its nose: left out", !badPos && !badVel && !badAge && !flat && feed.count === 0 && feed.feed.every((v) => v === 0));
}

// 4. The session input: its guard and its call
{
  check("4. setRemoteCars is a session input", V4_SESSION_INPUT_TYPES.includes("setRemoteCars"));
  const good = new Float32Array(304);
  good[0] = 1;
  const ok = sessionInputOf({ type: "setRemoteCars", feed: good });
  const short = sessionInputOf({ type: "setRemoteCars", feed: new Float32Array(303) });
  const arr = sessionInputOf({ type: "setRemoteCars", feed: Array.from(good) });
  const nan = new Float32Array(304);
  nan[17] = NaN;
  const bad = sessionInputOf({ type: "setRemoteCars", feed: nan });
  check("4. a 304-float feed passes; short, a plain array or a NaN refused", ok !== null && ok.type === "setRemoteCars" && short === null && arr === null && bad === null);
  let got: Float32Array | null = null;
  const applied = applySessionInput({ set_remote_cars: (f) => void (got = f) }, { type: "setRemoteCars", feed: good });
  const lacking = applySessionInput({}, { type: "setRemoteCars", feed: good });
  check("4. applied through set_remote_cars; a build without it: false", applied && got === good && !lacking);
}

// 5. touchOtherPlayers with V4's feed: solid cars into it, none pushed on the TS car; a ghost left out
{
  let pushes = 0;
  const car = {
    worldPosition: new THREE.Vector3(0, 1.25, 0),
    worldQuaternion: new THREE.Quaternion(),
    vxMs: 40,
    vyMs: 0,
    yawRateRadS: 0,
    applyRigidBodyCollision: () => void pushes++,
  } as unknown as SimulatorCar;
  const frame = (v4: OnlineContactFrame["v4Feed"]): OnlineContactFrame => ({
    dtS: 1 / 60,
    driving: true,
    collisionMode: "on",
    localSafetyGhost: false,
    race: null,
    frame: null,
    guard: null,
    guardSelf: { x: 0, z: 0, vx: 0, vz: 40 },
    inPitlane: () => false,
    v4Feed: v4,
  });
  // A solid car right on top of the player's, a ghost beside it, the room's AI car skipped
  const peers = [peer("solid", 0.5, 0.5), peer("ghost", 0.5, -0.5, 0, { ghost: true }), peer("bot", 0, 1, 0, { isAiPeer: true })];
  const feed = new V4RemoteFeed();
  feed.begin();
  const hits = touchOtherPlayers(car, peers, frame({ feed, ageS: 0.004 }), { x: 0, z: 40 });
  feed.end();
  check("5. V4 drives: the solid car goes into the feed, the ghost and the room's AI car don't", feed.count === 1 && feed.peerAt(0) === "solid" && near(feed.feed[15], 0.004));
  check("5. and the TS car takes no push (V4 resolves it)", pushes === 0 && hits === 0);
  check("5. the ghost is drawn see-through, as before", peers[1].passThrough === true && peers[0].passThrough === false);
  const parked = new V4RemoteFeed();
  parked.begin();
  touchOtherPlayers(car, peers, { ...frame({ feed: parked, ageS: 0 }), driving: false }, { x: 0, z: 40 });
  parked.end();
  check("5. a car not driven this frame feeds none", parked.count === 0);
}

console.log(failures === 0 ? `All ${checks} V4 remote car checks passed.` : `${failures} of ${checks} checks failed.`);
if (failures > 0) process.exitCode = 1;
