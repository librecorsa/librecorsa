/**
 * Checks the music player's recovery and the OS's media controls (src/lib/audio/bgm-controller.ts) on a stand-in audio
 * graph: a pause from outside (headphones out, a call) holds the music until the next press or the call's end, while
 * the player's own pauses and a file's end do not; a network error fetches the file again from where it was, a missing
 * file or one failing again and again is skipped; the lock screen shows the track, and its Play, Pause and Next work, a
 * Pause holding the music for this visit with nothing saved;
 * the shuffle carries on across visits, an opener plays only on a device's first visit, and a track loaded beforehand
 * but never played goes back to its shuffle; a phone plays the light copies, and the MP3s where they are missing.
 * Run: npx tsx scripts/verify/verify-music-playback.ts
 */
import { AudioBGMController, MAX_LOAD_TRIES, RETRY_S, preferLiteMusic, type ShuffleSave, type ShuffleStore } from '../../src/lib/audio/bgm-controller';
import { MUSIC_TRACKS, musicTrack, type MusicPool } from '../../src/lib/audio/music-catalog';

let passed = 0;
function check(name: string, cond: boolean, detail = ''): void {
  if (!cond) {
    console.error(`FAIL ${name} ${detail}`);
    process.exit(1);
  }
  passed++;
  console.log(`  ok  ${name}${detail ? `  (${detail})` : ''}`);
}

type Listener = { type: string; fn: () => void; once: boolean };
const fire = (list: Listener[], type: string) => {
  for (const l of [...list]) {
    if (l.type !== type) continue;
    if (l.once) list.splice(list.indexOf(l), 1);
    l.fn();
  }
};

/** Chromium's timeline, as far as curves go: a hold inside a curve that itself began at an earlier hold throws */
class FakeParam {
  static refusals = 0;
  private curves: { t0: number; s: number; afterHold: boolean }[] = [];
  private heldAt = -1;
  constructor(public value = 0) {}
  cancelAndHoldAtTime(t: number): void {
    const running = this.curves.find((c) => c.t0 < t && t < c.t0 + c.s);
    if (running?.afterHold) {
      FakeParam.refusals++;
      throw new Error('NotSupportedError: setValueCurveAtTime overlaps setValueCurveAtTime');
    }
    this.curves = this.curves.filter((c) => c.t0 <= t);
    if (running) {
      running.s = t - running.t0;
      this.heldAt = t;
    }
  }
  cancelScheduledValues(t: number): void {
    this.curves = this.curves.filter((c) => c.t0 < t);
    if (this.heldAt >= t) this.heldAt = -1;
  }
  setValueAtTime(v: number): void {
    this.value = v;
  }
  linearRampToValueAtTime(v: number): void {
    this.value = v;
  }
  exponentialRampToValueAtTime(v: number): void {
    this.value = v;
  }
  setValueCurveAtTime(curve: Float32Array, t: number, s: number): void {
    this.curves.push({ t0: t, s, afterHold: this.heldAt === t });
    this.value = curve[curve.length - 1];
  }
}

const fakeNode = () => ({ connect(): void {} });

class FakeContext {
  static now = 0;
  static last: FakeContext | null = null;
  state = 'running';
  resumes = 0;
  readonly listeners: Listener[] = [];
  constructor() {
    FakeContext.last = this;
  }
  get currentTime(): number {
    return FakeContext.now;
  }
  destination = {};
  createGain() {
    return { ...fakeNode(), gain: new FakeParam(1) };
  }
  createBiquadFilter() {
    return { ...fakeNode(), type: '', frequency: new FakeParam(), Q: new FakeParam(), gain: new FakeParam() };
  }
  createMediaElementSource() {
    return fakeNode();
  }
  createDynamicsCompressor() {
    return { ...fakeNode(), threshold: new FakeParam(), knee: new FakeParam(), ratio: new FakeParam(), attack: new FakeParam(), release: new FakeParam() };
  }
  addEventListener(type: string, fn: () => void): void {
    this.listeners.push({ type, fn, once: false });
  }
  removeEventListener(): void {}
  /** The OS moves the context: an interruption (iOS) and its end */
  move(state: string): void {
    this.state = state;
    fire(this.listeners, 'statechange');
  }
  resume() {
    this.resumes++;
    return Promise.resolve();
  }
  close() {
    return Promise.resolve();
  }
}

class FakeAudio {
  /** play() refuses (no press yet) while this is set */
  static refuse = false;
  static made: FakeAudio[] = [];
  preload = '';
  crossOrigin: string | null = null;
  paused = true;
  ended = false;
  currentTime = 0;
  readyState = 0;
  seeking = false;
  duration = NaN;
  error: { code: number } | null = null;
  srcSets = 0;
  plays = 0;
  private srcAttr: string | null = null;
  private readonly listeners: Listener[] = [];
  constructor() {
    FakeAudio.made.push(this);
  }
  get src(): string {
    return this.srcAttr ?? '';
  }
  set src(v: string) {
    this.srcAttr = v;
    this.srcSets++;
    this.paused = true;
    this.ended = false;
    this.error = null;
    this.currentTime = 0;
    this.readyState = v.startsWith('data:') ? 4 : 1;
  }
  getAttribute(name: string): string | null {
    return name === 'src' ? this.srcAttr : null;
  }
  removeAttribute(): void {
    this.srcAttr = null;
  }
  load(): void {}
  play(): Promise<void> {
    if (FakeAudio.refuse && !this.src.startsWith('data:')) return Promise.reject(new DOMException('no press yet', 'NotAllowedError'));
    this.plays++;
    this.paused = false;
    return Promise.resolve();
  }
  /** The player's own pause: the browser fires `pause` after it (the check fires it with `fire`) */
  pause(): void {
    this.paused = true;
  }
  /** Paused from outside: headphones out, a call */
  outsidePause(): void {
    this.paused = true;
    this.fire('pause');
  }
  /** The file fails: a network error (2) or not there (4) */
  fail(code: number): void {
    this.error = { code };
    this.fire('error');
  }
  tick(t: number): void {
    this.currentTime = t;
    this.fire('timeupdate');
  }
  fire(type: string): void {
    fire(this.listeners, type);
  }
  addEventListener(type: string, fn: () => void, opts?: { once?: boolean }): void {
    this.listeners.push({ type, fn, once: opts?.once === true });
  }
  removeEventListener(): void {}
}

class FakeMetadata {
  title: string;
  artist: string;
  album: string;
  artwork: unknown[];
  constructor(init: { title: string; artist: string; album: string; artwork: unknown[] }) {
    this.title = init.title;
    this.artist = init.artist;
    this.album = init.album;
    this.artwork = init.artwork;
  }
}

const mediaSession = {
  metadata: null as FakeMetadata | null,
  playbackState: 'none',
  handlers: new Map<string, () => void>(),
  setActionHandler(action: string, fn: (() => void) | null): void {
    if (fn) this.handlers.set(action, fn);
    else this.handlers.delete(action);
  },
};

class MemoryStore implements ShuffleStore {
  value: ShuffleSave | null = null;
  load(): unknown {
    return this.value ? JSON.parse(JSON.stringify(this.value)) : null;
  }
  save(value: ShuffleSave): void {
    this.value = JSON.parse(JSON.stringify(value));
  }
}

async function main(): Promise<void> {
  const g = globalThis as unknown as Record<string, unknown>;
  const pressListeners: Listener[] = [];
  g.window = {
    AudioContext: FakeContext,
    addEventListener(type: string, fn: () => void): void {
      pressListeners.push({ type, fn, once: false });
    },
    removeEventListener(type: string, fn: () => void): void {
      const at = pressListeners.findIndex((l) => l.type === type && l.fn === fn);
      if (at >= 0) pressListeners.splice(at, 1);
    },
  };
  const docListeners: Listener[] = [];
  const doc = {
    hidden: false,
    addEventListener(type: string, fn: () => void): void {
      docListeners.push({ type, fn, once: false });
    },
    removeEventListener(type: string, fn: () => void): void {
      const at = docListeners.findIndex((l) => l.type === type && l.fn === fn);
      if (at >= 0) docListeners.splice(at, 1);
    },
  };
  g.document = doc;
  const setHidden = (hidden: boolean) => {
    doc.hidden = hidden;
    for (const l of [...docListeners]) if (l.type === 'visibilitychange') l.fn();
  };
  g.Audio = FakeAudio;
  g.MediaMetadata = FakeMetadata;
  /** What the server answers a HEAD with (a missing file: 404; a dropped request answers 200 on the check) */
  let headStatus = 404;
  let heads = 0;
  g.fetch = async () => {
    heads++;
    return { status: headStatus, ok: headStatus < 300 };
  };
  Object.defineProperty(globalThis, 'navigator', { value: { mediaSession }, configurable: true });
  let clockMs = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let timerId = 0;
  g.setTimeout = (fn: () => void, ms: number) => {
    timers.set(++timerId, { at: clockMs + ms, fn });
    return timerId;
  };
  g.clearTimeout = (id: number) => timers.delete(id);
  const advance = (ms: number) => {
    const end = clockMs + ms;
    for (;;) {
      const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      clockMs = due[1].at;
      FakeContext.now = clockMs / 1000;
      due[1].fn();
    }
    clockMs = end;
    FakeContext.now = clockMs / 1000;
  };
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
  const press = async (type = 'keydown') => {
    for (const l of [...pressListeners]) if (l.type === type) l.fn();
    await settle();
  };
  const cue = (pool: MusicPool | null, arm: MusicPool | null = null) => ({ pool, duck: false, driveEq: false, arm, load: 0 });
  const levels = { volume: 1, muted: false, musicMuted: false, menu: 1, race: 1, results: 1 };

  const player = async (store: ShuffleStore | null = null, lite = false) => {
    FakeAudio.made = [];
    FakeAudio.refuse = false;
    pressListeners.length = 0;
    docListeners.length = 0;
    doc.hidden = false;
    timers.clear();
    mediaSession.metadata = null;
    mediaSession.playbackState = 'none';
    mediaSession.handlers.clear();
    const c = new AudioBGMController(store, lite);
    c.setLevels(levels);
    c.unlock();
    await settle();
    return { c, decks: FakeAudio.made, ctx: FakeContext.last! };
  };
  /** The deck the music is on */
  const activeEl = (c: AudioBGMController, decks: FakeAudio[]) => decks[c.debugState().active];
  const startMenu = async (c: AudioBGMController) => {
    c.setCue(cue('menu'));
    await settle();
    advance(1500);
    await settle();
  };

  console.log('A pause from outside');
  {
    const { c, decks } = await player();
    await startMenu(c);
    const el = activeEl(c, decks);
    const id = c.current?.id;
    check('the menus play', !el.paused && Boolean(id));
    const loads = el.srcSets;
    el.outsidePause();
    await settle();
    check('headphones out: the deck waits', el.paused && c.debugState().decks[c.debugState().active].blocked);
    check('…and listens for the next press', pressListeners.some((l) => l.type === 'keydown'));
    check('the lock screen shows it paused', mediaSession.playbackState === 'paused');
    advance(10_000);
    await settle();
    check('it does not start again by itself', el.paused);
    await press();
    check('the next press plays it on', !el.paused && c.current?.id === id);
    check('…the same file, not a new load', el.srcSets === loads);
    check('the lock screen shows it playing', mediaSession.playbackState === 'playing');
    check('the press listeners are gone', pressListeners.length === 0);
  }
  {
    const { c, decks } = await player();
    await startMenu(c);
    const el = activeEl(c, decks);
    el.paused = true;
    el.ended = true;
    el.fire('pause');
    await settle();
    check('a file\'s own end is not a pause from outside', !c.debugState().decks[c.debugState().active].blocked && pressListeners.length === 0);
  }
  {
    const { c, decks } = await player();
    await startMenu(c);
    const first = activeEl(c, decks);
    c.playNextInPool();
    await settle();
    advance(1500);
    await settle();
    first.fire('pause');
    await settle();
    check('a skip\'s fade-out pause is the player\'s own', pressListeners.length === 0 && !activeEl(c, decks).paused);
  }
  {
    // A dropped request fades the music before it out at once, and the track fades in when it is fetched again; a skip
    // in that fade-in turns it round, and a page hidden in the turn holds inside a curve that began at a hold, which
    // Chromium refuses (seen in a real phone-sized Chromium)
    const { c, decks } = await player();
    await startMenu(c);
    headStatus = 200;
    c.playNextInPool();
    await settle();
    activeEl(c, decks).fail(2);
    await settle();
    advance(RETRY_S * 1000 + 10);
    await settle();
    advance(300);
    await settle();
    c.playNextInPool();
    await settle();
    advance(250);
    await settle();
    const refusals = FakeParam.refusals;
    let threw: unknown = null;
    try {
      setHidden(true);
    } catch (e) {
      threw = e;
    }
    check('a hidden page while a fade-in turns round: no refused hold', threw === null && FakeParam.refusals === refusals, String(threw ?? ''));
    check('…and every deck pauses', decks.every((d) => d.paused));
    setHidden(false);
    await settle();
    check('…and the music plays on when it is back', !activeEl(c, decks).paused);
  }
  {
    const { c, decks, ctx } = await player();
    await startMenu(c);
    const el = activeEl(c, decks);
    ctx.move('interrupted');
    el.outsidePause();
    await settle();
    check('a call (iOS): the music waits', el.paused);
    ctx.move('running');
    await settle();
    check('the call ends: the music plays on without a press', !el.paused);
    check('an interrupted context is resumed on a press', (() => {
      ctx.state = 'interrupted';
      const before = ctx.resumes;
      c.unlock();
      return ctx.resumes === before + 1;
    })());
  }
  {
    const { c, decks } = await player();
    FakeAudio.refuse = true;
    c.setCue(cue('menu'));
    await settle();
    check('a play refused before any press listens for one', pressListeners.length > 0 && activeEl(c, decks).paused);
    FakeAudio.refuse = false;
    await press('pointerup');
    check('…and the press plays it', !activeEl(c, decks).paused);
  }

  console.log('Files that fail');
  {
    const { c, decks } = await player();
    await startMenu(c);
    const el = activeEl(c, decks);
    const id = c.current!.id;
    const loads = el.srcSets;
    el.currentTime = 42;
    el.fail(2);
    await settle();
    check('a network error: the track is not dropped at once', c.current?.id === id && el.srcSets === loads);
    advance(RETRY_S * 1000 + 10);
    await settle();
    check('it is fetched again', el.srcSets === loads + 1 && el.getAttribute('src')?.includes(`${id}.mp3`) === true);
    check('…from where it was', el.currentTime === 42);
    advance(1500);
    await settle();
    check('…and plays', !el.paused && c.current?.id === id);
    check('nothing is left out', c.debugState().unavailable.length === 0);
  }
  {
    const { c, decks } = await player();
    await startMenu(c);
    const id = c.current!.id;
    headStatus = 404;
    activeEl(c, decks).fail(4);
    await settle();
    await settle();
    advance(1500);
    await settle();
    check('a missing file: the next track plays', c.current !== null && c.current.id !== id);
    check('…and the missing one is left out', c.debugState().unavailable.includes(id));
  }
  {
    const { c, decks } = await player();
    await startMenu(c);
    const el = activeEl(c, decks);
    const id = c.current!.id;
    const loads = el.srcSets;
    headStatus = 200;
    const asked = heads;
    el.fail(4);
    await settle();
    await settle();
    check('"not supported" on a file the server has (a request dropped before its first bytes): asked', heads === asked + 1);
    advance(RETRY_S * 1000 + 10);
    await settle();
    check('…and fetched again, not skipped', c.current?.id === id && el.srcSets === loads + 1 && c.debugState().unavailable.length === 0);
    headStatus = 404;
  }
  {
    const { c, decks } = await player();
    await startMenu(c);
    const id = c.current!.id;
    for (let i = 1; i < MAX_LOAD_TRIES; i++) {
      activeEl(c, decks).fail(2);
      advance(RETRY_S * i * 1000 + 10);
      await settle();
    }
    check(`${MAX_LOAD_TRIES - 1} network errors: still the same track`, c.current?.id === id);
    activeEl(c, decks).fail(2);
    await settle();
    advance(1500);
    await settle();
    check(`the last try: left out, the next plays`, c.debugState().unavailable.includes(id) && c.current?.id !== id);
  }

  console.log('The OS\'s media controls');
  {
    const { c } = await player();
    await startMenu(c);
    const t = musicTrack(c.current!.id)!;
    const meta = mediaSession.metadata;
    check('the lock screen names the track', meta?.title === t.title && meta?.artist === t.composer && meta?.album === t.performer);
    check('…with the game\'s icon', JSON.stringify(meta?.artwork).includes('icon-512.png'));
    check('Play, Pause and Next are taken', ['play', 'pause', 'nexttrack'].every((a) => mediaSession.handlers.has(a)));
    mediaSession.handlers.get('nexttrack')!();
    await settle();
    advance(1500);
    await settle();
    check('Next skips', c.current?.id !== t.id && mediaSession.metadata?.title === musicTrack(c.current!.id)!.title);
    /** What the session is told, as arguments (it saves the player's music switch) */
    const told: unknown[][] = [];
    const heard: string[] = [];
    const unset = c.setRemote((...args: unknown[]) => void told.push(args));
    const unhear = c.subscribe((now, pausedByOs) => heard.push(`${now ? 'track' : 'none'} ${pausedByOs}`));
    const later = async () => {
      await settle();
      advance(1500);
      await settle();
    };
    const id = c.current!.id;
    const el = activeEl(c, FakeAudio.made);
    el.currentTime = 42;
    mediaSession.handlers.get('pause')!();
    await later();
    check('Pause (headphones, a media key) holds the music', c.current === null && el.paused && mediaSession.playbackState === 'paused');
    check('…and is told to no session: nothing is saved', told.length === 0, JSON.stringify(told));
    check('…but the page hears it, to show the music off', c.pausedByOs && heard.at(-1) === 'none true', heard.join());
    // Every press in the game unlocks and sets the same levels again
    c.unlock();
    c.setLevels({ ...levels });
    await press();
    await later();
    check('a press in the game leaves it held', c.current === null && el.paused);
    c.setCue(cue('race'));
    await later();
    check('…so does the next race', c.current === null);
    c.setCue(cue('menu'));
    await later();
    check('…and the way back to the menus', c.current === null);
    mediaSession.handlers.get('play')!();
    await later();
    check('Play brings it back where it was', c.current?.id === id && el.currentTime === 42 && !el.paused);
    check('…and the session switches on music that was off', told.length === 1 && heard.at(-1) === 'track false', heard.join());

    mediaSession.handlers.get('pause')!();
    await later();
    check('the title\'s button plays it on', c.playOn() && c.current?.id === id);
    await later();
    check('…once: then it is the plain switch again', !c.playOn() && !c.pausedByOs && !el.paused);

    mediaSession.handlers.get('pause')!();
    await later();
    c.setLevels({ ...levels, musicMuted: true });
    await later();
    check('switched off in the game meanwhile: off', c.current === null);
    c.setLevels({ ...levels });
    await later();
    check('switched on again in the settings: the music plays', c.current?.id === id && !c.pausedByOs);

    c.setLevels({ ...levels, race: 0 });
    c.setCue(cue('race'));
    await later();
    mediaSession.handlers.get('pause')!();
    c.setCue(cue('menu'));
    await later();
    check('a Pause in a race without music holds nothing', c.current !== null && !c.pausedByOs);
    c.setLevels({ ...levels, musicMuted: true });
    await later();
    mediaSession.handlers.get('pause')!();
    c.setLevels({ ...levels });
    await later();
    check('…nor one with the music switched off', c.current !== null && !c.pausedByOs);

    unhear();
    const calls: string[] = [];
    c.setRemote(() => void calls.push('new'));
    unset();
    mediaSession.handlers.get('play')!();
    check('an old session\'s unset leaves the newer one', calls.join() === 'new');
  }

  console.log('The shuffle across visits');
  {
    const store = new MemoryStore();
    const openers = MUSIC_TRACKS.filter((t) => t.opener).map((t) => t.id);
    const a = (await player(store)).c;
    await startMenu(a);
    check('a device\'s first visit opens with an opener', openers.includes(a.current!.id));
    check('the shuffle is saved', store.value?.opener === true && (store.value?.bags.menu?.queue.length ?? 0) > 0);
    const next = store.value!.bags.menu!.queue[0];
    const b = (await player(store)).c;
    await startMenu(b);
    check('the next visit carries on the run', b.current?.id === next, `${b.current?.id} vs ${next}`);
    const menuCount = MUSIC_TRACKS.filter((t) => t.pool === 'menu').length;
    const seen = new Set<string>([a.current!.id, b.current!.id]);
    for (let i = 0; i < menuCount - 2; i++) {
      const v = (await player(store)).c;
      await startMenu(v);
      seen.add(v.current!.id);
    }
    check('a visit each: every menu track once before any repeats', seen.size === menuCount, `${seen.size} of ${menuCount}`);
    store.value = { opener: false, bags: { menu: { queue: ['nope', 42 as unknown as string], last: 'race-not-menu' } } };
    const d = (await player(store)).c;
    await startMenu(d);
    check('a broken save starts a fresh run', d.current !== null && musicTrack(d.current.id)?.pool === 'menu');
  }
  {
    const store = new MemoryStore();
    const { c } = await player(store);
    await startMenu(c);
    c.setCue(cue(null, 'race'));
    await settle();
    advance(1500);
    await settle();
    const armed = c.debugState().decks.find((d) => d.armed);
    check('the grid: a race track loads beforehand', armed?.pool === 'race' && Boolean(armed.track));
    check('…out of the race shuffle', store.value?.bags.race?.last === armed?.track);
    c.setCue(cue('menu'));
    await settle();
    advance(1500);
    await settle();
    c.playNextInPool();
    await settle();
    advance(1500);
    await settle();
    check('back to the menus, a skip takes that deck', !c.debugState().decks.some((d) => d.armed));
    check('the unplayed race track goes back to come next', store.value?.bags.race?.queue[0] === armed?.track);
    c.setCue(cue('race'));
    await settle();
    advance(1500);
    await settle();
    check('the next race starts with it', c.current?.id === armed?.track);
  }

  console.log('Light copies');
  {
    check('no HE-AAC in this browser: the MP3s', preferLiteMusic() === false);
    const { c, decks } = await player(null, true);
    await startMenu(c);
    const el = activeEl(c, decks);
    const id = c.current!.id;
    check('a phone plays the light copy', el.getAttribute('src')?.endsWith(`/music/lite/${id}.m4a`) === true);
    const lead = musicTrack(id)!.startS ?? 0;
    check('…from the same start point', el.currentTime === lead, `${el.currentTime} vs ${lead}`);
    c.playNextInPool();
    await settle();
    advance(1500);
    await settle();
    check('the next track too', activeEl(c, decks).getAttribute('src')?.includes('/music/lite/') === true);
  }
  {
    const { c, decks } = await player(null, true);
    await startMenu(c);
    const el = activeEl(c, decks);
    const id = c.current!.id;
    headStatus = 404;
    el.fail(4);
    await settle();
    await settle();
    advance(1500);
    await settle();
    check('no light copy here: the same track from its MP3', c.current?.id === id && el.getAttribute('src')?.endsWith(`/music/${id}.mp3`) === true && !el.paused);
    check('…not counted as a failure', c.debugState().unavailable.length === 0);
    c.playNextInPool();
    await settle();
    advance(1500);
    await settle();
    check('the MP3s from then on', activeEl(c, decks).getAttribute('src')?.endsWith('.mp3') === true);
  }
  {
    // Both decks asked for a light copy before the first 404 came back (a skip while the first loaded)
    const { c, decks } = await player(null, true);
    c.setCue(cue('menu'));
    await settle();
    c.playNextInPool();
    await settle();
    const second = activeEl(c, decks);
    const first = decks.find((d) => d !== second)!;
    const id = c.current!.id;
    headStatus = 404;
    first.fail(4);
    second.fail(4);
    await settle();
    await settle();
    advance(1500);
    await settle();
    check(
      'two light copies missing at once: the second plays from its MP3 too',
      c.current?.id === id && second.getAttribute('src')?.endsWith(`/music/${id}.mp3`) === true && !second.paused,
      `${c.current?.id} ${second.getAttribute('src')}`
    );
    check('…and nothing is left out', c.debugState().unavailable.length === 0, JSON.stringify(c.debugState().unavailable));
  }

  console.log(`\n${passed} checks passed`);
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
