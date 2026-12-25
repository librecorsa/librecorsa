/**
 * Circuits nobody has signed off yet: hidden everywhere (`trackListed`, hosted-content.ts). Put a circuit's id on a
 * line here to hide it, and take the line out to show it.
 *
 * While a circuit is here it is in no menu and no career round, its link (`?track=`) does not open it, and its pairs
 * are left out of the races' list (net/race-rotation.ts). The weekly calendar is not changed by it: the first week on
 * one of the circuits added for this release is Lusail's, 22 March 2027 (weekly-challenge.ts), so a circuit still here
 * then needs that week given to another.
 *
 * No imports: the race server's Worker reads this too.
 */
export const CIRCUITS_ON_HOLD: ReadonlySet<string> = new Set<string>([]);
