/**
 * What the game does with a room a `librecorsa://join/<code>` link asks to join while it runs (the desktop app hands it
 * over, crates/lc-desktop/src/links.rs).
 *
 * On the title menu, out of any room, it is taken as a `?room=` invite is: joined at once where an invite would be
 * (invite-join.ts `inviteJoinsAtOnce`), else the Multiplayer panel opens on its code for the player to press Join.
 *
 * Anywhere else (driving, a replay, the career screen, already in a room or a race entry) it waits: nobody is pulled out
 * of a drive or a room by a link. Once the player is back on the title out of any room, the Multiplayer panel opens on
 * its code, and nothing is joined before they press Join: a link that waited may be minutes old by then.
 *
 * Only the latest link counts; one the app hands over later replaces one still waiting.
 */

/** What the link's room does now */
export type JoinLinkAct = "join" | "panel" | "wait";

export interface JoinLinkView {
  /** The title menu is up, with nothing over it that holds a race of its own (the career screen) */
  onTitle: boolean;
  /** In a room, or in a race entry's lobby */
  inRoom: boolean;
  /** The link has waited: it never joins at once after that */
  held: boolean;
  /** A `?room=` invite here would join at once (invite-join.ts) */
  joinsAtOnce: boolean;
}

export function joinLinkAct(view: JoinLinkView): JoinLinkAct {
  if (!view.onTitle || view.inRoom) return "wait";
  return view.joinsAtOnce && !view.held ? "join" : "panel";
}
