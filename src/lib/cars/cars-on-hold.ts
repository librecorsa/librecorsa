/**
 * Cars the game's physics has no measured calibration for yet: hidden everywhere (`carListed`, hosted-content.ts), rather
 * than driven on guesses. Take a car's line out once it passes the car check (scripts/car-check.sh).
 *
 * While a car is here: its link (`?car=`) and a saved choice open the default car, the saved choice kept for the day the
 * car is back; a career season in it says the car is not in this version and offers the series' others, its history
 * kept; its pairs are left out of the races' list (net/race-rotation.ts). The weekly calendar is not changed by it: the
 * first week of one of these is 24 May 2027 (weekly-challenge.ts), so a car still here in the spring needs that week
 * given to another.
 *
 * No imports: the race server's Worker reads this too.
 */
export const CARS_ON_HOLD: ReadonlySet<string> = new Set([
  "ka100",
  // Off hold only once both bounds verify-lamborghini-diablo-se30-jota.ts prints as HELD pass (spin, body slip)
  "lamborghini-diablo-se30-jota",
  // Off hold once its brake map is within verify-v4-brake-map's bound at every speed (one was 22 % off on 25 December)
  "legends-car",
]);
