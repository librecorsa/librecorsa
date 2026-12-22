import type { LocalizedLanding, LocalizedSlug } from "../localized-types";
import ar from "./ar";
import de from "./de";
import es from "./es";
import fr from "./fr";
import id from "./id";
import it from "./it";
import ja from "./ja";
import ko from "./ko";
import pt from "./pt";
import tr from "./tr";
import vi from "./vi";
import zhCn from "./zh-cn";
import zhTw from "./zh-tw";

export const LOCALIZED_LANDINGS: Record<LocalizedSlug, LocalizedLanding> = {
  es,
  pt,
  id,
  de,
  it,
  fr,
  ko,
  ja,
  tr,
  "zh-tw": zhTw,
  "zh-cn": zhCn,
  vi,
  ar,
};
