// The search titles, descriptions and headings that count cars and circuits. The counts come from the lists a build
// has, so a copy without the hosted content never states or names what it lacks. A title that ends with the site's
// name is written without it: the root layout's "%s | LibreCorsa" template adds it.

/** The circuits /circuits names, in this order, as far as the build lists them; `title` marks the two its title does */
const FEATURED_CIRCUITS: readonly { id: string; name: string; title?: string }[] = [
  { id: "nordschleife", name: "Nürburgring Nordschleife", title: "Nordschleife" },
  { id: "monaco", name: "Monaco", title: "Monaco" },
  { id: "daytona", name: "Daytona" },
  { id: "sebring", name: "Sebring" },
  { id: "road_america", name: "Road America" },
];

const count = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;

const andList = (names: readonly string[]): string =>
  names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : (names[0] ?? "");

/** /circuits: `circuitIds` are the listed venues that aren't hill climbs. A clone's production build lists none */
export function circuitsCopy(circuitIds: readonly string[], hillClimbs: number) {
  const n = circuitIds.length;
  if (!n) {
    return {
      title: "Circuits",
      description: "The circuits of LibreCorsa, the free browser racing sim, are played on librecorsa.org.",
      heading: "Circuits in LibreCorsa",
    };
  }
  const named = FEATURED_CIRCUITS.filter((c) => circuitIds.includes(c.id));
  const inTitle = named.flatMap((c) => (c.title ? [c.title] : []));
  const rest = n - named.length;
  const circuits = !named.length
    ? count(n, "circuit")
    : rest
      ? `${named.map((c) => c.name).join(", ")} and ${count(rest, "more circuit")}`
      : andList(named.map((c) => c.name));
  const hills = hillClimbs ? count(hillClimbs, "hill climb") : "";
  return {
    title: `${n} Race ${n === 1 ? "Track" : "Tracks"} to Drive${inTitle.length ? `: ${inTitle.join(", ")}` : ""}`,
    description: `${circuits}${hills ? `, plus ${hills}` : ""}. Lengths, turns and layouts, all free to drive in your browser.`,
    heading: `${count(n, "circuit")}${hills ? ` and ${hills}` : ""} in LibreCorsa`,
  };
}

/** /cars: a build that lists no car shows where they are played instead of the list */
export function carsCopy(cars: number) {
  if (!cars) {
    return {
      title: "Cars",
      description: "The cars of LibreCorsa, the free browser racing sim, are played on librecorsa.org.",
      heading: "Cars in LibreCorsa",
    };
  }
  return {
    title: `${cars} Sim Racing Cars: Formula, GT3, Hypercar`,
    description: `All ${cars} cars in LibreCorsa, class by class: formula cars, GT3 and GTE, hypercars, prototypes, stock cars, classics and road cars. Free to drive in your browser.`,
    heading: `${count(cars, "car")} in LibreCorsa`,
  };
}

/** /browser-racing-simulator: without the hosted cars there is nothing to count */
export function browserRacingDescription(cars: number, circuits: number): string {
  const counts = cars ? `${count(cars, "car")}, ${count(circuits, "circuit")}, ` : "";
  return `A free browser racing game with real sim physics: ${counts}AI races and an open online race every 15 minutes. Nothing to download, no ads.`;
}
