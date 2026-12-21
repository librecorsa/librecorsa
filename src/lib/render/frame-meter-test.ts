/**
 * The game's drawn-frame count for the Discord Activity's test panel (frame-meter.ts).
 *
 *   npx tsx src/lib/render/frame-meter-test.ts
 *
 * Not run by CI (the verify suites are discovered from scripts/verify).
 */
import { drawnFramesLastSecond, noteDrawnFrame, resetFrameMeter } from './frame-meter';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(60)} ${detail}`);
  if (!ok) failures.push(name);
};

check('before any frame: none to count', drawnFramesLastSecond(1000) === null);
for (let i = 0; i < 120; i++) noteDrawnFrame(1000 + i * (1000 / 60));
check('60 fps for two seconds: 60 in the last second', drawnFramesLastSecond(3000) === 60, `${drawnFramesLastSecond(3000)}`);
check('a frame after the reading is not counted', drawnFramesLastSecond(2000) === 61, `${drawnFramesLastSecond(2000)}`);
check('the game stopped drawing: 0, not null', drawnFramesLastSecond(10_000) === 0);
resetFrameMeter();
for (let i = 0; i < 2000; i++) noteDrawnFrame(i * (1000 / 480));
check('480 fps (past the ring): all 480 counted', drawnFramesLastSecond(2000 * (1000 / 480)) === 480, `${drawnFramesLastSecond(2000 * (1000 / 480))}`);
resetFrameMeter();
for (let i = 0; i < 12; i++) noteDrawnFrame(i * 83);
check('12 fps: 12', drawnFramesLastSecond(11 * 83) === 12);

console.log(failures.length === 0 ? '\nAll passed' : `\n${failures.length} failed`);
process.exit(failures.length === 0 ? 0 : 1);
