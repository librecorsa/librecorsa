// Contact diagnosis probe (page init script): every animation frame (~60 Hz) each field car's commanded speed cap and
// line bias against its actual speed and offset from its line, pedals, V4 status flags, race distance; a ring of the
// last 2.5 s per car; on each new contact episode (the field's own count: a pair's touch 1 s after its last) the 2 s
// before it for both cars. Works on the V4 field (V4AiField) and the TS field on the page (?sim=main, AiOpponentField).
(() => {
  const W = window;
  const RING = 150, WIN = 120;
  const D = (W.__diag = { episodes: [], stats: {}, frames: 0, err: null, field: null, impacts: [], retirements: [], punctures: [] });
  const seenFlags = new Map();
  const rings = new Map();
  const lineOff = (sm, id) => {
    const gt3 = sm.racingLineOffsetGt3 ?? sm.racingLineOffset;
    const norm = id === "road" ? (sm.racingLineOffsetRoad ?? gt3) : id === "gt3" ? gt3 : sm.racingLineOffset;
    return norm * sm.width * 0.3;
  };
  const fin = (x, d = 2) => (Number.isFinite(x) ? +x.toFixed(d) : null);
  const statOf = (code) => (D.stats[code] ??= { capN: 0, capSq: 0, capMaxOver: 0, capMaxAbs: 0, capOverN: 0, capOverSq: 0, capOver1N: 0, biasN: 0, biasSq: 0, biasMaxAbs: 0, n: 0 });
  const wrap = (f) => {
    f.__diagWrapped = true;
    D.field = f.constructor?.name ?? null;
    const L = () => (f.v4Track ?? f.track)?.totalLengthM ?? 0;
    const noteContact = f.noteContact.bind(f);
    f.noteContact = (ia, ib) => {
      try {
        const key = Math.min(ia, ib) * 256 + Math.max(ia, ib);
        const last = f.contactAt.get(key);
        if (last === undefined || f.raceTimeS - last > 1) {
          const A = f.cars[ia], B = f.cars[ib];
          const ra = rings.get(A.code) ?? [], rb = rings.get(B.code) ?? [];
          const n = Math.min(ra.length, rb.length, WIN);
          const len = L();
          const win = [];
          for (let k = n; k >= 1; k--) {
            const a = ra[ra.length - k], b = rb[rb.length - k];
            let ds = b.s - a.s; if (len > 0) { ds = ((ds % len) + len) % len; if (ds > len / 2) ds -= len; }
            win.push({ t: a.t, gapM: fin(ds), latGapM: fin(b.lat - a.lat), a: [a.v, a.cap, a.off, a.bias, a.thr, a.brk, a.fl], b: [b.v, b.cap, b.off, b.bias, b.thr, b.brk, b.fl] });
          }
          D.episodes.push({ t: fin(f.raceTimeS), phase: f.phase, start: f.raceTimeS < 20, a: A.code, b: B.code, aPlayer: !!A.isPlayer, bPlayer: !!B.isPlayer, sA: fin(A.sim.sMeters, 1), sB: fin(B.sim.sMeters, 1), distA: fin(A.distM, 1), distB: fin(B.distM, 1), lapA: A.sim.telemetry?.lapCount ?? null, impactMs: null, win });
        }
      } catch (e) { D.err = String(e).slice(0, 200); }
      noteContact(ia, ib);
    };
    // the closing speed: V4's through its outside contacts, the TS field's through its own report
    if (typeof f.reportOutsideContact === "function") {
      const roc = f.reportOutsideContact.bind(f);
      f.reportOutsideContact = (ia, ib, impactMs) => {
        const before = D.episodes.length;
        roc(ia, ib, impactMs);
        if (D.episodes.length > before) D.episodes[D.episodes.length - 1].impactMs = fin(impactMs);
        D.impacts.push([fin(f.raceTimeS), f.cars[ia]?.code, f.cars[ib]?.code, fin(impactMs)]);
      };
    }
    const rc = f.reportContact.bind(f);
    f.reportContact = (carA, carB, touch, impactMs) => {
      const e = D.episodes.at(-1);
      if (e && e.impactMs === null && ((e.a === carA.code && e.b === carB.code) || (e.a === carB.code && e.b === carA.code))) e.impactMs = fin(impactMs);
      if (D.field !== "V4AiField") D.impacts.push([fin(f.raceTimeS), carA.code, carB.code, fin(impactMs)]);
      rc(carA, carB, touch, impactMs);
    };
  };
  const tick = () => {
    try {
      const f = W.__lcSim?.session?.race?.field;
      if (f && Array.isArray(f.cars) && f.cars.length && typeof f.noteContact === "function") {
        if (!f.__diagWrapped) wrap(f);
        D.frames++;
        const track = f.v4Track ?? f.track;
        const link = f.link;
        const racing = f.phase === "racing";
        if (racing && f.raceTimeS > 0 && !(f.raceTimeS - (D.__ordT ?? -9) < 0.5)) { D.__ordT = f.raceTimeS; (D.order ??= []).length < 3000 && D.order.push([fin(f.raceTimeS, 2), f.cars.filter((q) => !q.isPlayer && !q.retired && Number.isFinite(q.distM)).sort((a, b) => b.distM - a.distM).map((q) => q.code), f.cars.filter((q) => !q.isPlayer && (q.pitRun || q.sim?.inPitLane || q.inPitLane)).map((q) => q.code)]); }
        for (const c of f.cars) {
          const sim = c.sim;
          if (!sim) continue;
          const sm = track?.getSampleAtDistance?.(sim.sMeters);
          const line = sm ? lineOff(sm, sim.racingLineId) : NaN;
          const ai = c.ai;
          const cap = ai ? ai.aiSpeedCapMs : undefined;
          const bias = ai ? ai.aiLineBiasM : undefined;
          const v = Math.abs(sim.vxMs ?? NaN);
          const off = sim.lateralOffsetM - line;
          const slot = ai?.slot;
          const r = { t: fin(f.raceTimeS, 3), s: sim.sMeters, lat: sim.lateralOffsetM, v: fin(v), cap: Number.isFinite(cap) ? fin(cap) : null, off: fin(off), bias: Number.isFinite(bias) ? fin(bias) : null, thr: fin(sim.telemetry?.throttle), brk: fin(sim.telemetry?.brake), fl: slot !== undefined && link?.carFlags ? link.carFlags[slot] : null, dmg: slot !== undefined && link?.carDamage ? fin(link.carDamage[slot], 3) : null, wear: slot !== undefined && link?.carTyreWear ? Array.from(link.carTyreWear.subarray(slot * 4, slot * 4 + 4)) : null, fuel: slot !== undefined && link?.carFuelKg ? fin(link.carFuelKg[slot], 2) : null };
          // V4: the moment a car's puncture or retirement flag goes on, with V4's damage then (0..1)
          if (slot !== undefined && link?.carFlags) {
            const fl = link.carFlags[slot], was = seenFlags.get(c.code) ?? 0;
            if ((fl & 128) && !(was & 128)) {
              const rg = (rings.get(c.code) ?? []).slice(-WIN);
              const sm2 = track?.getSampleAtDistance?.(sim.sMeters);
              D.punctures.push({ t: fin(f.raceTimeS), code: c.code, s: fin(sim.sMeters, 1), dmg: fin(link.carDamage?.[slot], 3), flags: fl, halfWidthM: sm2 ? fin(sm2.width / 2) : null, win: rg.map((q) => [q.t, fin(q.s, 1), fin(q.lat), q.v, q.cap, q.off, q.bias, q.thr, q.brk, q.fl, q.dmg, q.wear, q.fuel]) });
            }
            if ((fl & 16) && !(was & 16)) D.retirements.push({ t: fin(f.raceTimeS), code: c.code, s: fin(sim.sMeters, 1), dmg: fin(link.carDamage?.[slot], 3), flags: fl, terminal: !!(fl & 32), punctured: !!(fl & 128), v: fin(v) });
            seenFlags.set(c.code, fl);
          } else if (c.retired && !seenFlags.get(c.code)) {
            seenFlags.set(c.code, 16);
            D.retirements.push({ t: fin(f.raceTimeS), code: c.code, s: fin(sim.sMeters, 1), dmg: fin(c.damage?.overall, 3), why: c.retiredReason, punctured: !!c.damage?.punctured?.some(Boolean) });
          }
          if (!slot && c.damage?.punctured?.some(Boolean) && !seenFlags.get("p" + c.code)) { seenFlags.set("p" + c.code, 1); D.punctures.push({ t: fin(f.raceTimeS), code: c.code, s: fin(sim.sMeters, 1), dmg: fin(c.damage?.overall, 3) }); }
          let ring = rings.get(c.code);
          if (!ring) rings.set(c.code, (ring = []));
          ring.push(r);
          // Per lap: each V4 car's tread gone (0..255 FL FR RL RR) and fuel, for wear past the race's distance
          if (slot !== undefined && link?.carLastLapS) { const k2 = "V" + c.code, n = link.carLaps[slot]; if (seenFlags.get(k2) !== n) { seenFlags.set(k2, n); (D.v4Laps ??= []).length < 600 && D.v4Laps.push([c.code, n, fin(link.carLastLapS[slot], 3), fin(link.carBestLapS[slot], 3), fin(f.raceTimeS, 3), fin(sim.sMeters, 1)]); } }
          { const pl = c.stats?.lapTimesMs; const k3 = "P" + c.code; if (pl && seenFlags.get(k3) !== pl.length) { seenFlags.set(k3, pl.length); (D.pageLaps ??= []).length < 600 && D.pageLaps.push([c.code, pl.length, pl.length ? pl[pl.length - 1] : null, fin(f.raceTimeS, 3), fin(sim.sMeters, 1)]); } }
          { const lap = sim.telemetry?.lapCount ?? null; const k = "L" + c.code; if (r.wear && lap !== null && seenFlags.get(k) !== lap) { seenFlags.set(k, lap); (D.lapWear ??= []).length < 400 && D.lapWear.push([c.code, lap, fin(f.raceTimeS), r.wear, r.fuel]); } }
          // Turn 8 (lap m 2960-3760): each AI car's lowest speed per lap, and where (m/s, lap m)
          if (!c.isPlayer && sim.sMeters >= 2960 && sim.sMeters <= 3760 && Number.isFinite(v)) { const k = c.code + "|" + (sim.telemetry?.lapCount ?? 0); const t8 = (D.t8 ??= {}); if (!(t8[k]?.[0] <= v)) t8[k] = [fin(v), fin(sim.sMeters, 1)]; }
          if (ring.length > RING) ring.shift();
          if (racing && !c.isPlayer && !c.retired && !c.pitRun && f.raceTimeS > 0) {
            const st = statOf(c.code);
            st.n++;
            if (Number.isFinite(cap) && cap > 0 && Number.isFinite(v)) {
              const e = v - cap;
              st.capN++; st.capSq += e * e; st.capMaxAbs = Math.max(st.capMaxAbs, Math.abs(e));
              if (e > 0) { st.capOverN++; st.capOverSq += e * e; st.capMaxOver = Math.max(st.capMaxOver, e); if (e > 1) st.capOver1N++; }
            }
            if (Number.isFinite(bias) && Number.isFinite(off)) {
              const e = off - bias;
              st.biasN++; st.biasSq += e * e; st.biasMaxAbs = Math.max(st.biasMaxAbs, Math.abs(e));
            }
            // Off the road: the car's centre past the game's track limit (m): the road's edge, plus 1.5 m where that side is
            // kerbed (course-limits.ts LAYOUT_KERB_M); `edgePast` keeps the distance past the bare asphalt edge, for information
            if (sm && Number.isFinite(sim.lateralOffsetM)) {
              const kerbSide = sim.lateralOffsetM >= 0 ? sm.kerbRight : sm.kerbLeft;
              const edgePast = Math.abs(sim.lateralOffsetM) - sm.width / 2;
              const past = edgePast - (kerbSide ? 1.5 : 0);
              if (!(st.offMax >= past)) { st.offMax = past; st.offMaxAt = [fin(f.raceTimeS), fin(sim.sMeters, 1), fin(sim.lateralOffsetM), fin(sm.width / 2)]; }
              // Every crossing of the edge (centre past it by any amount): start, peak and end
              if (past > 0) {
                if (!st.edgeRef) { st.edgeRef = { code: c.code, lap: sim.telemetry?.lapCount ?? null, t: fin(f.raceTimeS), s: fin(sim.sMeters, 1), v: fin(v), side: sim.lateralOffsetM > 0 ? "R" : "L", kerb: Boolean(kerbSide), maxPast: 0, maxEdgePast: 0 }; (D.edges ??= []).length < 400 && D.edges.push(st.edgeRef); }
                if (edgePast > st.edgeRef.maxEdgePast) st.edgeRef.maxEdgePast = fin(edgePast);
                if (past > st.edgeRef.maxPast) { st.edgeRef.maxPast = fin(past); st.edgeRef.maxS = fin(sim.sMeters, 1); st.edgeRef.maxV = fin(v); st.edgeRef.maxT = fin(f.raceTimeS); }
              } else if (st.edgeRef) { st.edgeRef.endT = fin(f.raceTimeS); st.edgeRef = null; }
              const offNow = past > 1;
              if (offNow) st.offN = (st.offN ?? 0) + 1;
              if (offNow && !st.offOn) { (D.offs ??= []).length < 200 && D.offs.push({ code: c.code, lap: sim.telemetry?.lapCount ?? null, dist: fin(c.distM, 1), t: fin(f.raceTimeS), s: fin(sim.sMeters, 1), lat: fin(sim.lateralOffsetM), halfW: fin(sm.width / 2), kerb: Boolean(kerbSide), v: fin(v), win: (rings.get(c.code) ?? []).slice(-60).map((q) => [q.t, fin(q.s, 1), fin(q.lat), q.v, q.cap, q.off, q.bias, q.thr, q.brk]) }); }
              if (!offNow && st.offOn && D.offs?.length) { const o = [...D.offs].reverse().find((x) => x.code === c.code); if (o && o.endT === undefined) { o.endT = fin(f.raceTimeS); o.maxPast = fin(st.offRunMax); } }
              st.offRunMax = offNow ? Math.max(st.offOn ? st.offRunMax : 0, past) : 0;
              st.offOn = offNow;
            }
          }
        }
      }
    } catch (e) { D.err = String(e).slice(0, 200); }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})();
