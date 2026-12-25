/**
 * The holiday decorations (src/lib/holiday.ts) come and go by the date alone, so the dates are what can go wrong: a day
 * early or late, the wrong greeting, or January taken for a new season (which would bring back what a visitor turned off).
 */
import assert from "node:assert/strict";
import { holidayOn } from "../../src/lib/holiday";

const on = (year: number, month: number, date: number, hour = 12) => holidayOn(new Date(year, month - 1, date, hour));

assert.equal(on(2026, 11, 30, 23), null, "30 November: not up yet");
assert.deepEqual(on(2026, 12, 1, 0), { season: "2026", greeting: "holidays" });
assert.equal(on(2026, 12, 23, 23)?.greeting, "holidays");
assert.equal(on(2026, 12, 24, 0)?.greeting, "christmas");
assert.equal(on(2026, 12, 26, 23)?.greeting, "christmas");
assert.equal(on(2026, 12, 27, 0)?.greeting, "newYear");
assert.deepEqual(on(2027, 1, 1, 0), { season: "2026", greeting: "newYear" }, "January belongs to the season of the December before");
assert.equal(on(2027, 1, 7, 23)?.greeting, "newYear");
assert.equal(on(2027, 1, 8, 0), null, "8 January: gone");
console.log("PASS: up from 1 December to 7 January, one season across the new year, the right greeting each day");

const up = Array.from({ length: 365 }, (_, i) => holidayOn(new Date(2026, 0, 1 + i, 12))).filter(Boolean).length;
assert.equal(up, 7 + 31, "Up on 38 days of a calendar year and no others");
console.log("PASS: up on 38 days of the year and no others");
