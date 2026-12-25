import type { CitySample } from "./samples";

/** Whose recordings the free-roam city is heard with (public/audio/city/); CREDITS.md names each one too */
export interface CitySoundCredit {
  id: CitySample;
  title: string;
  author: string;
  url: string;
  license: string;
  licenseUrl: string;
}

const CC0 = { license: "CC0 1.0", licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/" };
const BY4 = { license: "CC BY 4.0", licenseUrl: "https://creativecommons.org/licenses/by/4.0/" };
const BY3 = { license: "CC BY 3.0", licenseUrl: "https://creativecommons.org/licenses/by/3.0/" };

export const CITY_SOUND_CREDITS: readonly CitySoundCredit[] = [
  { id: "day", title: "CITY AMBIENCE for CLEAN LOOP.wav", author: "ListenTonyBoy", url: "https://freesound.org/people/ListenTonyBoy/sounds/325506/", ...CC0 },
  { id: "night", title: "city night hum 01 160927_0989.wav", author: "klankbeeld", url: "https://freesound.org/people/klankbeeld/sounds/361088/", ...BY4 },
  { id: "people", title: "Crowd - City Sidewalk- SAMPLE.wav", author: "OGsoundFX", url: "https://freesound.org/people/OGsoundFX/sounds/423007/", ...BY4 },
  { id: "roll", title: "car passing by.wav", author: "brunobegot", url: "https://freesound.org/people/brunobegot/sounds/441881/", ...CC0 },
  { id: "horn", title: "My Car Horn - Beep.wav", author: "fogma", url: "https://freesound.org/people/fogma/sounds/26186/", ...BY3 },
  { id: "thud", title: "Car_Door_Hit", author: "mickyman5000", url: "https://freesound.org/people/mickyman5000/sounds/340539/", ...CC0 },
  { id: "crunch", title: "Clank Car Crash Collision", author: "qubodup", url: "https://freesound.org/people/qubodup/sounds/151624/", ...CC0 },
  { id: "glass", title: "Car Crash (with Glass)", author: "magnuswaker", url: "https://freesound.org/people/magnuswaker/sounds/592388/", ...CC0 },
];
