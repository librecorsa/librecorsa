import Link from "next/link";
import { HomeHub } from "@/components/home/HomeHub";
import { GAME_FACTS } from "@/components/home/home-data";
import { HostedOnlyPage } from "@/components/home/HostedOnlyPage";
import { NoBrowserTranslate } from "@/components/NoBrowserTranslate";
import enHome from "@/i18n/messages/en/home.json";
import { withBasePath } from "@/lib/base-path";
import { CAR_CLASSES, CARS } from "@/lib/cars/car-registry";
import { buildHomeData } from "@/lib/home/build-home-data";
import { HREFLANG_MAP, LOCALIZED_SLUGS } from "@/lib/seo/localized-types";
import { DISCORD_NAME, DISCORD_URL, DOCS_URL, REPO_URL, SITE_NAME } from "@/lib/site";
import { CIRCUIT_VENUES, circuitType, type CircuitVenue } from "@/lib/track-registry";

const isHillClimb = (v: CircuitVenue) => v.layouts.every((t) => circuitType(t) === "hillclimb");

/** Server-rendered semantic summary for crawlers and screen readers, built from live registries */
function HomeOverview() {
  const groups = CAR_CLASSES.map((carClass) => ({
    carClass,
    cars: CARS.filter((c) => c.classId === carClass.id).sort((a, b) => b.year - a.year),
  })).filter((g) => g.cars.length > 0);

  const circuits = CIRCUIT_VENUES.filter((v) => !isHillClimb(v));
  const hillClimbs = CIRCUIT_VENUES.filter(isHillClimb);
  const layoutCount = circuits.reduce((total, v) => total + v.layouts.length, 0);

  return (
    <section aria-label={`${SITE_NAME} overview`} className="sr-only">
      <h2>What {SITE_NAME} is</h2>
      <p>
        {SITE_NAME} is a free, open-source browser racing simulator built around a 500 Hz vehicle dynamics model. It runs
        directly in modern desktop, mobile, and tablet browsers using WebGL2 (with WebGPU support on compatible desktop
        browsers), with no install and no account required to drive. There are no ads, no paywalls, and no paid tiers;
        voluntary donations keep the servers running and unlock nothing in the game.
      </p>
      <p>
        The simulator engine source code is published on{" "}
        <a href={REPO_URL}>GitHub</a> under the GNU Affero General Public License v3.0 or later (AGPLv3), with
        additional terms. Most cars and circuits are community-made assets hosted exclusively on librecorsa.org with
        their creators’ permission and full in-game attribution.
      </p>
      <ul>
        {GAME_FACTS.map((fact) => {
          const { label, text } = enHome.hub.facts[fact];
          return (
            <li key={fact}>
              {label}: {text}
            </li>
          );
        })}
      </ul>

      <h2>Cars &amp; classes</h2>
      <p>
        {SITE_NAME} currently lists {CARS.length} drivable cars across {groups.length} racing classes, spanning modern
        open-wheel prototypes, closed-wheel GT racers, endurance hypercars and prototypes, stock cars, historic classics,
        road cars, and Formula Student. Browse the complete list with creator credits on the{" "}
        <Link href="/cars">cars catalogue</Link>, or explore single-seaters in the{" "}
        <Link href="/f1-browser-game">F1 browser game guide</Link>.
      </p>
      {groups.map(({ carClass, cars }) => (
        <div key={carClass.id}>
          <h3>{carClass.title}</h3>
          <p>
            {carClass.sub}. Cars ({cars.length}):{" "}
            {cars.map((car) => `${car.title} (${car.year})`).join(", ")}.
          </p>
        </div>
      ))}

      <h2>Circuits &amp; hill climbs</h2>
      <p>
        Drive {circuits.length} circuits ({layoutCount} total layouts) and {hillClimbs.length} point-to-point hill{" "}
        {hillClimbs.length === 1 ? "climb" : "climbs"}, including permanent road courses, street circuits, an oval, and
        RISE Motordrome (built specifically for {SITE_NAME}). View lengths, turn counts, directions, and creator credits
        on the <Link href="/circuits">circuits page</Link>.
      </p>
      {circuits.length > 0 ? (
        <p>
          Circuits:{" "}
          {circuits
            .map((v) =>
              v.layouts.length > 1
                ? `${v.name} (${v.country}, ${v.layouts.length} layouts)`
                : `${v.name} (${v.country})`,
            )
            .join(", ")}
          .
        </p>
      ) : null}
      {hillClimbs.length > 0 ? (
        <p>
          Hill climbs: {hillClimbs.map((v) => `${v.name} (${v.country})`).join(", ")}.
        </p>
      ) : null}

      <h2>Modes, controls &amp; platforms</h2>
      <p>
        {SITE_NAME} includes Career mode, Time Trials, Weekly Challenges, custom AI races, hot laps with ghost
        recordings, and online multiplayer. Join scheduled open races every 15 minutes (with longer endurance races on
        the hour) or host private rooms with invite links and room codes for up to 16 drivers. Custom weather, dynamic
        rain, drying tracks, and time-of-day lighting work across every mode.
      </p>
      <p>
        Play with keyboard, mouse steering, Xbox or PlayStation gamepads (including DualSense adaptive triggers,
        haptics, and lightbar feedback in Chrome or Edge), mobile touch or tilt controls, or force-feedback racing
        wheels via direct browser WebHID support or a lightweight Windows bridge. Besides playing in a browser, native
        desktop apps (Windows, macOS, Linux) add offline caching and local mod support, the Android app offers
        full-screen racing, and experimental WebXR VR headset support lets you race from the cockpit.
      </p>

      <h2>Official site &amp; resources</h2>
      <p>
        librecorsa.org is the sole official {SITE_NAME} website. Unaffiliated third-party sites using the name (such as
        librecorsa.com, librecorsa.games, librecorsa.shop, or librecorsaplay.com) are not run by the project and may
        serve intrusive ads or pop-ups.
      </p>
      <ul>
        <li>
          <a href={withBasePath("/play")}>Play {SITE_NAME} in your browser</a>
        </li>
        <li>
          <Link href="/cars">Cars list and creator credits</Link>
        </li>
        <li>
          <Link href="/circuits">Circuits, layouts, and hill climbs</Link>
        </li>
        <li>
          <Link href="/download">Download desktop and Android apps</Link>
        </li>
        <li>
          <Link href="/stats">Public anonymous stats</Link>
        </li>
        <li>
          <Link href="/guides">Guides (controls, wheels, FPS, 2026 rules)</Link>
        </li>
        <li>
          <Link href="/safe">Is {SITE_NAME} safe? Official verification</Link>
        </li>
        <li>
          <Link href="/f1-browser-game">F1 browser game</Link>
        </li>
        <li>
          <Link href="/browser-racing-simulator">Browser racing simulator</Link>
        </li>
        <li>
          <Link href="/open-source-racing-sim">Open-source racing simulator</Link>
        </li>
        <li>
          <Link href="/about">About {SITE_NAME}</Link>
        </li>
        <li>
          <Link href="/press">Press coverage and media kit</Link>
        </li>
        <li>
          <Link href="/support">Support {SITE_NAME} and modders</Link>
        </li>
        <li>
          <Link href="/privacy">Privacy policy</Link>
        </li>
        <li>
          <Link href="/terms">Terms of service</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/`}>Documentation and guides</a>
        </li>
        <li>
          <a href={DISCORD_URL}>Official {DISCORD_NAME} server</a>
        </li>
        <li>
          <a href="/llms.txt">llms.txt index</a>
        </li>
      </ul>
      <h3>Languages</h3>
      <ul>
        {LOCALIZED_SLUGS.map((slug) => (
          <li key={slug}>
            <Link href={`/${slug}`} hrefLang={HREFLANG_MAP[slug]}>
              {SITE_NAME} ({HREFLANG_MAP[slug]})
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The home page: the game's circuits, cars and press, with Drive into the game at /play */
export default function HomePage() {
  // A copy with nothing to drive (a clone without the hosted content) says where the game is played
  if (CIRCUIT_VENUES.length === 0) return <HostedOnlyPage missing="circuits" />;
  if (CARS.length === 0) return <HostedOnlyPage missing="cars" />;

  const data = buildHomeData();

  // Old links to "/" that belong to the game go on to /play from the root layout (forward-to-game.ts)
  return (
    <>
      <NoBrowserTranslate />
      <HomeHub data={data} />
      <HomeOverview />
    </>
  );
}
