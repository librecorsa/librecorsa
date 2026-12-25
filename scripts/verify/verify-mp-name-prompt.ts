/**
 * The driver name is asked for before a player hosts or joins a room while it is still the one the game made up
 * (playtest: most players raced as "Swift Otter 12"), once per browser and never again
 * (src/lib/settings/mp-name-prompt.ts, `bugesera.mp-name-asked`).
 *
 *   npx tsx scripts/verify/verify-mp-name-prompt.ts
 *
 * localStorage is stood in for.
 */
export {};

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(80)} ${detail}`);
  if (!ok) failures.push(name);
};

const KEY = 'bugesera.mp-name-asked';
const store = new Map<string, string>();
let blocked = false;
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => {
      if (blocked) throw new Error('blocked');
      return store.get(k) ?? null;
    },
    setItem: (k: string, v: string) => {
      if (blocked) throw new Error('blocked');
      store.set(k, v);
    },
  },
});

async function main() {
  const settings = await import('../../src/lib/settings/player-settings');
  const prompt = (await import('../../src/lib/settings/mp-name-prompt').catch(() => null)) as typeof import('../../src/lib/settings/mp-name-prompt') | null;
  check('the prompt\'s rule is there (src/lib/settings/mp-name-prompt.ts)', prompt !== null);
  if (prompt) {
    const { MP_NAME_ASKED_KEY, shouldAskMpName, markMpNameAsked, mpNameAsked, mpNameDraft } = prompt;
    check('its key is bugesera.mp-name-asked', MP_NAME_ASKED_KEY === KEY, MP_NAME_ASKED_KEY);
    const madeUp = { ...settings.DEFAULT_PLAYER_SETTINGS.profile, name: 'Swift Otter 12', generated: true };
    const chosen = { ...madeUp, name: 'Ayrton', generated: false };
    check('a made-up name, never asked: ask', shouldAskMpName(madeUp) === true);
    check('a name the player chose (or kept): never ask', shouldAskMpName(chosen) === false);
    check('a profile that doesn\'t say (an older caller): never ask', shouldAskMpName({}) === false && shouldAskMpName(undefined) === false);
    check('not asked yet', mpNameAsked() === false);
    markMpNameAsked();
    check('asked: kept in this browser', store.has(KEY) && mpNameAsked() === true);
    check('asked once: a made-up name is not asked about again', shouldAskMpName(madeUp) === false);
    store.clear();
    blocked = true;
    check('storage blocked: not asked at all (it could not be remembered, and would ask every time)', shouldAskMpName(madeUp) === false);
    markMpNameAsked();
    blocked = false;
    check('…and nothing throws', true);

    check('a name as typed is cleaned as the Profile pane cleans it', mpNameDraft('  Ayrton  ', 'Swift Otter 12').name === settings.sanitizeDriverName('  Ayrton  '));
    check('the same name: nothing to rename', mpNameDraft('Swift Otter 12', 'Swift Otter 12').changed === false);
    check('another name: a rename', mpNameDraft('Ayrton', 'Swift Otter 12').changed === true);
    check('nothing typed: no rename (the name stays)', mpNameDraft('   ', 'Swift Otter 12').changed === false);
    check('longer than a name can be: cut to 16 characters', Array.from(mpNameDraft('x'.repeat(40), 'a').name).length === 16);
  }

  if (failures.length > 0) {
    console.error(`\n${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log('\nAll name prompt checks passed');
}

void main();
