import { HomeHub } from "@/components/home/HomeHub";
import { NoBrowserTranslate } from "@/components/NoBrowserTranslate";
import { I18nProvider } from "@/i18n/I18nProvider";
import enCommon from "@/i18n/messages/en/common.json";
import enGame from "@/i18n/messages/en/game.json";
import enHome from "@/i18n/messages/en/home.json";
import enMenu from "@/i18n/messages/en/menu.json";
import type { MessageNamespace, PartialMessages } from "@/i18n/types";
import { CARS } from "@/lib/cars/car-registry";
import { buildHomeData } from "@/lib/home/build-home-data";
import { CIRCUIT_VENUES } from "@/lib/track-registry";

const HOME_NAMESPACES: readonly MessageNamespace[] = ["home", "common", "game", "menu"];
const HOME_FULL_NAMESPACES: readonly MessageNamespace[] = ["home", "common"];
const HOME_ENGLISH: PartialMessages = {
  home: enHome,
  common: enCommon,
  menu: {
    title: {
      stats: enMenu.title.stats,
      privacy: enMenu.title.privacy,
      terms: enMenu.title.terms,
      press: enMenu.title.press,
    },
  },
  game: {
    circuitQuality: enGame.circuitQuality,
    carQuality: enGame.carQuality,
    circuitType: enGame.circuitType,
    carClass: enGame.carClass,
    support: enGame.support,
    source: enGame.source,
  },
};

/** The home page: the game's circuits, cars and press, with Drive into the game at /play */
export default async function HomePage() {
  // A copy with nothing to drive (a clone without the hosted content) says where the game is played
  if (CIRCUIT_VENUES.length === 0) {
    const { HostedOnlyPage } = await import("@/components/home/HostedOnlyPage");
    return <HostedOnlyPage missing="circuits" />;
  }
  if (CARS.length === 0) {
    const { HostedOnlyPage } = await import("@/components/home/HostedOnlyPage");
    return <HostedOnlyPage missing="cars" />;
  }

  const data = buildHomeData();

  // Old links to "/" that belong to the game go on to /play from the root layout (forward-to-game.ts)
  return (
    <>
      <NoBrowserTranslate />
      <I18nProvider namespaces={HOME_NAMESPACES} english={HOME_ENGLISH} fullNamespaces={HOME_FULL_NAMESPACES}>
        <HomeHub data={data} />
      </I18nProvider>
    </>
  );
}
