// Browser workload for bench-peer-rigs.mjs. Run the same driver against each checkout.
import * as THREE from 'three';
import { loadLc26Template } from '@/lib/lc26-car-model';
import { vehicleModelSpec } from '@/lib/cars/vehicle-models';
import { getActiveTrackData, setActiveTrack } from '@/lib/track-data';
import { MultiplayerSyncManager, type NetworkVehiclePacket } from '@/lib/sim/multiplayer-sync';
import { SimVisualFxManager } from '@/lib/sim/visual-fx';

export async function measure(draw = false) {
  setActiveTrack('test_pad', await (await fetch('/test.json')).json());
  const track = getActiveTrackData(1200);
  const car = vehicleModelSpec('lc26').createSim(track, null);
  car.resetToStartGrid(true);
  car.aiAutopilot = true;
  let tick = 0;
  let now = 0;
  const dt = 1 / 60;
  const sync = new MultiplayerSyncManager({ clock: () => now });
  const fx = new SimVisualFxManager();
  fx.setGraphicsQuality('low');
  fx.setSimplerOpponents(true);
  fx.setMaxVisibleCars(8);
  const scene = new THREE.Scene();
  scene.matrixAutoUpdate = false;
  scene.add(fx.group);
  // The matrix walk is timed explicitly below, including when this view is rendered.
  scene.matrixWorldAutoUpdate = false;
  const renderer = draw ? new THREE.WebGLRenderer({ antialias: false }) : null;
  if (renderer) {
    renderer.setSize(960, 540);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x888888, 2));
  }
  const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.1, 1500);
  const packets = Array.from({ length: 23 }, (_, i): NetworkVehiclePacket => ({
    peerId: 'peer_' + i, driverCode: 'P' + i, teamColorHex: '#ff8822', vehicle: 'lc26',
    pos: [0, 0, 0], quat: [0, 0, 0, 1], linVel: [0, 0, 40], angVel: [0, 0, 0],
    wheelRPMs: [800, 800, 800, 800], brake: 0, throttle: 0.6, steerAngle: 0,
    speedKmh: 144, trackS: 0, timestampMs: 0,
  }));
  function frame() {
    now = ++tick * dt * 1000;
    car.step(dt, {});
    camera.position.copy(car.worldPosition);
    camera.position.y += 3;
    camera.quaternion.copy(car.worldQuaternion);
    camera.rotateY(Math.PI);
    camera.updateMatrixWorld();
    fx.noteMainView(camera);
    if (tick % 2 === 1) {
      for (const [i, packet] of packets.entries()) {
        const s = track.getSampleAtDistance(car.sMeters + 10 + i * 12);
        packet.pos = [s.position.x, s.position.y + 0.4, s.position.z];
        packet.trackS = s.s;
        packet.timestampMs = now;
        packet.seq = (tick - 1) / 2;
        sync.ingestPacket(packet, false, now);
      }
    }
    const peers = sync.update(now, null);
    for (const peer of peers) peer.passThrough = tick <= 2;
    fx.update(dt, car.worldQuaternion, car.vxMs, car.wheels, peers);
    const start = performance.now();
    scene.updateMatrixWorld();
    const walk = performance.now() - start;
    fx.syncFxPool(camera, renderer ? 540 : 720);
    if (renderer) {
      renderer.render(scene, camera);
      renderer.getContext().finish();
    }
    return walk;
  }
  // Preload the same body for each page before building and warming both opponent looks.
  if (!await loadLc26Template()) throw new Error('LC26 model unavailable. Run npm run fetch-dev-content.');
  await fx.prewarm('lc26');
  fx.hidePrewarmed();
  for (let i = 0; i < 60; i++) frame();
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  const cpu: number[] = [];
  const matrices: number[] = [];
  for (let i = 0; i < 400; i++) {
    const start = performance.now();
    matrices.push(frame());
    cpu.push(performance.now() - start);
  }
  const summary = (samples: number[]) => {
    samples.sort((a, b) => a - b);
    return { medianMs: samples[199], p95Ms: samples[379] };
  };
  let imageHash: string | undefined;
  if (renderer) {
    const gl = renderer.getContext();
    const rgba = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
    gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    let hash = 2166136261;
    for (const byte of rgba) hash = Math.imul(hash ^ byte, 16777619);
    imageHash = (hash >>> 0).toString(16);
  }
  return {
    frame: summary(cpu), matrices: summary(matrices), ...fx.visibleCarStats(),
    triangles: renderer?.info.render.triangles, imageHash, finalPosition: car.worldPosition.toArray(),
  };
}
