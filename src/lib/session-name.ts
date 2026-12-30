/**
 * What a drive outside a race, qualifying or the time trial is to the player. The sim, the saves and the server call all
 * of them "practice"; only the solo circuit drive is a hot lap, so the others are named for what they are.
 */
export type SoloSession = "hotLap" | "hillClimb" | "practice" | "testDay" | "freeRoam";

export function soloSessionOf(s: {
  freeRoam: boolean;
  /** A career's test day */
  testDay: boolean;
  /** In a private room, or entered in an online race: the practice before it */
  room: boolean;
  pointToPoint: boolean;
}): SoloSession {
  if (s.freeRoam) return "freeRoam";
  if (s.testDay) return "testDay";
  if (s.room) return "practice";
  return s.pointToPoint ? "hillClimb" : "hotLap";
}
