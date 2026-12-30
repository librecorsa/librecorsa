/**
 * The guided first lap's instruction as one plain line, for the headset's HUD (drive-session.ts): the page's card isn't
 * seen in there. Written as the card's words change; null while no lesson runs
 */
let line: string | null = null;
export const lessonLine = {
  get: (): string | null => line,
  set: (next: string | null): void => {
    line = next;
  },
};
