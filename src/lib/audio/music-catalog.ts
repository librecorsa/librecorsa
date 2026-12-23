/**
 * The soundtrack: public-domain classical recordings (CC0 or US government works), one MP3 each under /music/,
 * loudness-matched to -16 LUFS (each one's remainder in gainDb). Each track belongs to one pool, and the music director
 * picks the pool from where the player is (music-director.ts): the menus, a race, the results and replays, or the
 * career's pre-race show (a cue cut to its scenes).
 */
import { text as tx } from "@/lib/text";
import type { ShowMarkers } from "@/lib/show/show-timeline";
import { withBasePath } from "@/lib/base-path";

/** The menus, a race, the flag and after; and the career's pre-race show (its own cue, never shuffled with the rest) */
export type MusicPool = "menu" | "race" | "results" | "show";

export interface MusicTrack {
  /** The file's name under /music/ and the id the settings keep */
  id: string;
  title: string;
  composer: string;
  performer: string;
  pool: MusicPool;
  /** The file's level against the -16 LUFS target: what the player adds to match the others (scripts/audio/music-cues.ts) */
  gainDb: number;
  /**
   * Where a play from the top starts (s): past the head silence, or for a race track with a quiet opening, at its first
   * loud section, so the music arrives at the lights out instead of under the engine
   */
  startS?: number;
  /** Where the music ends before a silent tail (s): the next track starts there; the file's end without one */
  endS?: number;
  licence: "CC0" | "Public domain";
  /** Where the recording comes from */
  source: string;
  /** One of these opens the menus the first time they play */
  opener?: boolean;
  /** The pre-race show's cue: where its sections fall, the scenes cut to them (show-timeline.ts) */
  show?: ShowMarkers;
}

const COMMONS = "Wikimedia Commons";
const MUSOPEN = "Musopen Kickstarter recordings (Internet Archive)";
const MUSOPEN_CHOPIN = "Musopen Chopin recordings (Internet Archive)";

export const MUSIC_TRACKS: readonly MusicTrack[] = [
  // The menus: one pool for every menu screen, so a track plays on across them
  { id: "air", title: "Air on the G String", composer: "J.S. Bach", performer: "US Air Force Strings", pool: "menu", gainDb: -0.7, startS: 4.24, endS: 178.8, licence: "Public domain", source: COMMONS, opener: true },
  { id: "clair-de-lune", title: "Clair de Lune", composer: "Claude Debussy", performer: "US Air Force Band of Flight, Wright Brass", pool: "menu", gainDb: -0.1, startS: 0.6, endS: 235.4, licence: "Public domain", source: COMMONS, opener: true },
  { id: "gymnopedie-1", title: "Gymnopédie No. 1", composer: "Erik Satie", performer: "Teknopazzo", pool: "menu", gainDb: -0.2, startS: 0.15, endS: 204.5, licence: "CC0", source: COMMONS },
  { id: "cello-suite-1-prelude", title: "Cello Suite No. 1: Prélude", composer: "J.S. Bach", performer: "Chris (Fopseh)", pool: "menu", gainDb: -0.4, startS: 0.22, endS: 154.6, licence: "CC0", source: COMMONS },
  { id: "nocturne-op9-2", title: "Nocturne in E-flat major, Op. 9 No. 2", composer: "Frédéric Chopin", performer: "Peter Johnston", pool: "menu", gainDb: 0.0, licence: "CC0", source: COMMONS },
  { id: "pathetique-rondo", title: "Sonata \"Pathétique\": III. Rondo", composer: "Ludwig van Beethoven", performer: "Paul Pitman", pool: "menu", gainDb: 0.2, startS: 0.04, endS: 275.1, licence: "CC0", source: COMMONS },
  { id: "grieg-morning", title: "Peer Gynt: Morning Mood", composer: "Edvard Grieg", performer: "Czech National Symphony Orchestra", pool: "menu", gainDb: 0.5, startS: 0.08, endS: 227.6, licence: "CC0", source: MUSOPEN },
  { id: "goldberg-aria", title: "Goldberg Variations: Aria", composer: "J.S. Bach", performer: "Shelley Katz", pool: "menu", gainDb: -0.8, startS: 4.09, licence: "CC0", source: MUSOPEN },
  { id: "suk-meditation", title: "Meditation on an Old Czech Chorale", composer: "Josef Suk", performer: "Musopen String Quartet", pool: "menu", gainDb: -1.0, startS: 0.37, endS: 404.7, licence: "CC0", source: MUSOPEN },
  { id: "dvorak-american-lento", title: "\"American\" Quartet: II. Lento", composer: "Antonín Dvořák", performer: "Musopen String Quartet", pool: "menu", gainDb: 0.3, startS: 0.28, licence: "CC0", source: MUSOPEN },
  { id: "haydn-lark-adagio", title: "\"Lark\" Quartet: II. Adagio cantabile", composer: "Joseph Haydn", performer: "Musopen String Quartet", pool: "menu", gainDb: 0.7, startS: 0.2, endS: 290.4, licence: "CC0", source: MUSOPEN },
  { id: "schubert-d664-andante", title: "Sonata in A major, D. 664: II. Andante", composer: "Franz Schubert", performer: "Paul Pitman", pool: "menu", gainDb: 0.4, startS: 2.0, endS: 290.7, licence: "CC0", source: MUSOPEN },
  { id: "hebrides-overture", title: "The Hebrides (Fingal's Cave)", composer: "Felix Mendelssohn", performer: "Czech National Symphony Orchestra", pool: "menu", gainDb: 0.8, startS: 0.41, licence: "CC0", source: MUSOPEN },
  { id: "chopin-raindrop", title: "Prelude Op. 28 No. 15 \"Raindrop\"", composer: "Frédéric Chopin", performer: "Jeannette Fang", pool: "menu", gainDb: 2.5, startS: 0.75, endS: 313.1, licence: "CC0", source: MUSOPEN_CHOPIN },
  { id: "jesu-joy", title: "Jesu, Joy of Man's Desiring", composer: "J.S. Bach", performer: "Orchestra Gli Armonici", pool: "menu", gainDb: 1.3, startS: 0.73, licence: "CC0", source: COMMONS },
  { id: "pathetique-adagio", title: "Sonata \"Pathétique\": II. Adagio cantabile", composer: "Ludwig van Beethoven", performer: "Paul Pitman", pool: "menu", gainDb: 6.5, licence: "CC0", source: COMMONS }, // 0.6 dB under -16 LUFS: its peaks stay at -1 dBFS at full volume
  { id: "chopin-waltz-64-2", title: "Waltz in C-sharp minor, Op. 64 No. 2", composer: "Frédéric Chopin", performer: "Olga Gurevich", pool: "menu", gainDb: 2.9, startS: 0.14, endS: 227.4, licence: "CC0", source: MUSOPEN_CHOPIN },
  { id: "chopin-tristesse", title: "Étude Op. 10 No. 3 \"Tristesse\"", composer: "Frédéric Chopin", performer: "Edward Neeman", pool: "menu", gainDb: 3.7, startS: 0.87, licence: "CC0", source: MUSOPEN_CHOPIN },
  { id: "la-campanella", title: "La Campanella", composer: "Franz Liszt", performer: "Romuald Greiss", pool: "menu", gainDb: 6.2, startS: 0.86, licence: "Public domain", source: COMMONS },

  // Racing: from the lights out (or the first metres of a lap) to the flag. The Saltarello, the Magic Flute, Egmont, the
  // Can-Can, the Scottish scherzo and the Florentiner open quietly (their first 20 s sit 4-14 LU under the whole): they
  // start at their first loud section
  { id: "william-tell", title: "William Tell Overture: Finale", composer: "Gioachino Rossini", performer: "US Marine Band", pool: "race", gainDb: -0.8, licence: "Public domain", source: COMMONS },
  { id: "toreador", title: "Carmen: Toreador", composer: "Georges Bizet", performer: "Musopen", pool: "race", gainDb: 0.7, startS: 0.07, endS: 270.4, licence: "CC0", source: COMMONS },
  { id: "hall-of-the-mountain-king", title: "In the Hall of the Mountain King", composer: "Edvard Grieg", performer: "Czech National Symphony Orchestra", pool: "race", gainDb: -2.0, startS: 0.17, endS: 151.9, licence: "CC0", source: MUSOPEN },
  { id: "italian-saltarello", title: "\"Italian\" Symphony: IV. Saltarello", composer: "Felix Mendelssohn", performer: "Czech National Symphony Orchestra", pool: "race", gainDb: 0.6, startS: 28.3, endS: 366.2, licence: "CC0", source: MUSOPEN },
  { id: "mozart-40-allegro", title: "Symphony No. 40: I. Molto allegro", composer: "W.A. Mozart", performer: "Czech National Symphony Orchestra", pool: "race", gainDb: 0.1, startS: 0.23, endS: 357.9, licence: "CC0", source: MUSOPEN },
  { id: "figaro-overture", title: "The Marriage of Figaro: Overture", composer: "W.A. Mozart", performer: "Czech National Symphony Orchestra", pool: "race", gainDb: -0.1, startS: 0.08, endS: 239.3, licence: "CC0", source: MUSOPEN },
  { id: "magic-flute-overture", title: "The Magic Flute: Overture", composer: "W.A. Mozart", performer: "Czech National Symphony Orchestra", pool: "race", gainDb: 0.4, startS: 90.4, licence: "CC0", source: MUSOPEN },
  { id: "brahms-4-giocoso", title: "Symphony No. 4: III. Allegro giocoso", composer: "Johannes Brahms", performer: "Czech National Symphony Orchestra", pool: "race", gainDb: 0.2, startS: 0.15, endS: 378.5, licence: "CC0", source: MUSOPEN },
  { id: "tchaikovsky-6-march", title: "\"Pathétique\" Symphony: III. Allegro molto vivace", composer: "Pyotr Ilyich Tchaikovsky", performer: "Czech National Symphony Orchestra", pool: "race", gainDb: -1.2, startS: 0.32, endS: 592.6, licence: "CC0", source: MUSOPEN },
  { id: "egmont-overture", title: "Egmont Overture", composer: "Ludwig van Beethoven", performer: "Czech National Symphony Orchestra", pool: "race", gainDb: -0.2, startS: 150.1, endS: 540.3, licence: "CC0", source: MUSOPEN },
  { id: "orpheus-can-can", title: "Orpheus in the Underworld: Can-Can", composer: "Jacques Offenbach", performer: "Musopen", pool: "race", gainDb: 2.0, startS: 15.6, endS: 106.2, licence: "Public domain", source: COMMONS },
  { id: "vivaldi-summer-presto", title: "The Four Seasons: Summer, III. Presto", composer: "Antonio Vivaldi", performer: "The Modena Chamber Orchestra", pool: "race", gainDb: 1.6, licence: "Public domain", source: COMMONS },
  { id: "mozart-40-finale", title: "Symphony No. 40: IV. Allegro assai", composer: "W.A. Mozart", performer: "Czech National Symphony Orchestra", pool: "race", gainDb: 0.9, startS: 0.28, endS: 284.1, licence: "CC0", source: MUSOPEN },
  { id: "mendelssohn-scottish-scherzo", title: "\"Scottish\" Symphony: II. Vivace non troppo", composer: "Felix Mendelssohn", performer: "Czech National Symphony Orchestra", pool: "race", gainDb: 3.0, startS: 40.8, endS: 263.5, licence: "CC0", source: MUSOPEN },
  { id: "florentiner-march", title: "Florentiner March", composer: "Julius Fučík", performer: "US Navy Band", pool: "race", gainDb: 3.3, startS: 18.0, endS: 351.4, licence: "Public domain", source: COMMONS },

  // The flag, the cool-down lap, the podium, the results and the replays
  { id: "canon-in-d", title: "Canon in D", composer: "Johann Pachelbel", performer: "US Air Force Strolling Strings", pool: "results", gainDb: -0.4, startS: 0.45, endS: 224.2, licence: "Public domain", source: COMMONS },
  { id: "italian-allegro", title: "\"Italian\" Symphony: I. Allegro vivace", composer: "Felix Mendelssohn", performer: "Czech National Symphony Orchestra", pool: "results", gainDb: -0.1, startS: 0.17, endS: 461.9, licence: "CC0", source: MUSOPEN },
  { id: "brahms-2-finale", title: "Symphony No. 2: IV. Allegro con spirito", composer: "Johannes Brahms", performer: "Czech National Symphony Orchestra", pool: "results", gainDb: -0.3, startS: 0.23, endS: 583.8, licence: "CC0", source: MUSOPEN },
  { id: "haydn-lark-allegro", title: "\"Lark\" Quartet: I. Allegro moderato", composer: "Joseph Haydn", performer: "Musopen String Quartet", pool: "results", gainDb: 0.1, startS: 0.13, endS: 370.9, licence: "CC0", source: MUSOPEN },
  { id: "dvorak-american-finale", title: "\"American\" Quartet: IV. Finale", composer: "Antonín Dvořák", performer: "Musopen String Quartet", pool: "results", gainDb: -0.5, startS: 0.13, endS: 350.4, licence: "CC0", source: MUSOPEN },
  { id: "chopin-military-polonaise", title: "Polonaise Op. 40 No. 1 \"Military\"", composer: "Frédéric Chopin", performer: "Aya Higuchi", pool: "results", gainDb: 0.4, startS: 0.34, endS: 311.0, licence: "CC0", source: MUSOPEN_CHOPIN },
  { id: "chopin-fantaisie-impromptu", title: "Fantaisie-Impromptu, Op. 66", composer: "Frédéric Chopin", performer: "Frank Levy", pool: "results", gainDb: 0.6, startS: 0.94, endS: 323.6, licence: "CC0", source: MUSOPEN_CHOPIN },
  { id: "stars-and-stripes", title: "The Stars and Stripes Forever", composer: "John Philip Sousa", performer: "US Marine Band", pool: "results", gainDb: 3.3, licence: "Public domain", source: COMMONS },
  { id: "holst-first-suite-march", title: "First Suite in E-flat: III. March", composer: "Gustav Holst", performer: "US Marine Band", pool: "results", gainDb: 4.1, licence: "Public domain", source: COMMONS },

  // The career's pre-race show: the finale's opening, cut so its brass returns on the tyres (43 s), its coda drives the
  // grid and peaks on pole (88 s), and its last chord holds over the start card. Played once, from the top
  { id: "show-new-world", title: "\"New World\" Symphony: IV. Allegro con fuoco", composer: "Antonín Dvořák", performer: "Musopen", pool: "show", gainDb: 0.4, startS: 0, endS: 105.4, licence: "Public domain", source: COMMONS, show: { tyresAtS: 43, gridAtS: 52, climaxS: 88 } },
];

/** The pre-race show's sections, from its cue */
export const SHOW_CUE_MARKERS: ShowMarkers | undefined = MUSIC_TRACKS.find((t) => t.pool === "show" && t.show)?.show;

export const MUSIC_TRACK_IDS: ReadonlySet<string> = new Set(MUSIC_TRACKS.map((t) => t.id));

export const musicTrack = (id: string): MusicTrack | undefined => MUSIC_TRACKS.find((t) => t.id === id);

export const musicUrl = (track: MusicTrack): string => withBasePath(`/music/${track.id}.mp3`);

/**
 * The light copy for phones and data saving: HE-AAC at 64 kbps, about half the MP3's size, encoded from it by
 * scripts/audio/music-lite.ts (same start, length and loudness)
 */
export const musicLiteUrl = (track: MusicTrack): string => withBasePath(`/music/lite/${track.id}.m4a`);

export const POOL_LABEL: Record<MusicPool, string> = {
  get menu() { return tx("game.music.poolMenu"); },
  get race() { return tx("game.music.poolRace"); },
  get results() { return tx("game.music.poolResults"); },
  get show() { return tx("game.music.poolShow"); },
};
