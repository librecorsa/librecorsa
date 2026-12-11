import type { NestedKeyOf } from "use-intl";
import type en from "./messages/en";

/** Every message, shaped as the English catalogue (src/i18n/messages/en) */
export type Messages = typeof en;

/** One top-level message namespace (corresponding to a JSON file under src/i18n/messages/<locale>/) */
export type MessageNamespace = keyof Messages;

/** Every message namespace in the catalogue */
export const ALL_NAMESPACES = [
  "common",
  "menu",
  "settings",
  "setup",
  "hud",
  "hudStyles",
  "home",
  "board",
  "game",
] as const satisfies readonly MessageNamespace[];

/** A full dotted message key, such as "menu.title.drive" (for text resolved outside React, src/i18n/runtime.ts) */
export type MessageKey = NestedKeyOf<Messages>;

/** A translation: any part of the English shape, the rest falling back to English key by key */
export type PartialMessages = { [K in keyof Messages]?: DeepPartial<Messages[K]> };
type DeepPartial<T> = T extends string ? string : T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T;

declare module "use-intl" {
  interface AppConfig {
    Messages: Messages;
  }
}
