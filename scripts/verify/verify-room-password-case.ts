/**
 * A room's password is case-sensitive (room-key.ts hashes it as typed), and the game says so: under both password
 * fields of the Multiplayer panel, and in what a guest is told when the room refuses the password typed.
 *
 *   npx tsx scripts/verify/verify-room-password-case.ts
 */
import { readFileSync } from 'node:fs';
import * as sync from '../../src/lib/sim/multiplayer-sync';
import { roomKeyFor } from '../../src/lib/net/room-key';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(76)} ${detail}`);
  if (!ok) failures.push(name);
};

async function main() {
  const [lower, upper] = await Promise.all([roomKeyFor('ABC123', 'secret'), roomKeyFor('ABC123', 'Secret')]);
  check('the password is hashed as typed: "secret" and "Secret" are two passwords', lower !== null && upper !== null && lower !== upper);

  const refusal = (sync as { roomPasswordRefusalText?: (wrong: boolean, roomCode: string) => string }).roomPasswordRefusalText;
  check('the refusal\'s words are there to ask (multiplayer-sync.ts roomPasswordRefusalText)', typeof refusal === 'function');
  if (refusal) {
    const wrong = refusal(true, 'ABC123');
    check('a wrong password: says so, names the room', wrong.includes('ABC123') && /wrong/i.test(wrong), wrong);
    check('…and that passwords are case-sensitive', /case-sensitive/i.test(wrong), wrong);
    const needed = refusal(false, 'ABC123');
    check('a room that only asks for its password says nothing of case yet', needed.includes('ABC123') && !/case-sensitive/i.test(needed), needed);
  }

  // (the panel's words are hud.json's: the game's own `text()` reads game.json only outside the page)
  const hud = JSON.parse(readFileSync('src/i18n/messages/en/hud.json', 'utf8')) as { multiplayerPanel: { room: Record<string, string> } };
  const hint = hud.multiplayerPanel.room.passwordCaseHint ?? '';
  check('the hint under the fields: "Passwords are case-sensitive"', /case-sensitive/i.test(hint), hint);
  const panel = readFileSync('src/components/hud/MultiplayerPanel.tsx', 'utf8');
  const fieldOf = (id: string) => panel.slice(panel.indexOf(`id="${id}"`), panel.indexOf('/>', panel.indexOf(`id="${id}"`)));
  check('the panel shows it under the host\'s password field', fieldOf('lc-room-password').includes('room.passwordCaseHint'));
  check('…and under the guest\'s', fieldOf('lc-room-join-password').includes('room.passwordCaseHint'));

  if (failures.length > 0) {
    console.error(`\n${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log('\nAll room password checks passed');
}

void main();
