import { TEXT_LINK } from "@/components/home/SitePage";
import { Icon } from "@/components/ui/icons";
import { creatorViews, type Creator, type CreatorVideo } from "@/lib/press";
import { CARD, CARD_ICON, compactCount, day, language } from "./press-ui";

/** Every language the creators speak, English for those without a code */
const languagesOf = (list: Creator[]) => new Set(list.map((c) => c.lang ?? "en"));

/** A creator's videos as rows, in their order: one video posted on several platforms (the same title) is one row */
function rowsOf(c: Creator): CreatorVideo[][] {
  const rows = new Map<string, CreatorVideo[]>();
  for (const v of c.videos) rows.set(v.title, [...(rows.get(v.title) ?? []), v]);
  return [...rows.values()];
}

const viewsOf = (videos: CreatorVideo[]) => videos.reduce((n, v) => n + (v.views ?? 0), 0);

/** "YouTube stream · 2 Dec 2026 · 10.8K views": what kind, when (the first post of a row) and how many views */
function Meta({ videos, platform }: { videos: CreatorVideo[]; platform: boolean }) {
  const first = videos.reduce((a, b) => (b.date < a.date ? b : a));
  const views = viewsOf(videos);
  return (
    <span className="lc-hint text-[13px]">
      {platform ? (
        <>
          {first.stream ? `${first.platform} stream` : first.platform} <span aria-hidden>·</span>{" "}
        </>
      ) : null}
      <span className="lc-mono whitespace-nowrap">{day(first.date)}</span>
      {views ? (
        <>
          {" "}
          <span aria-hidden>·</span> {compactCount(views)} views
        </>
      ) : null}
    </span>
  );
}

const ROW_TITLE = "line-clamp-2 text-[15px] leading-snug font-medium text-pretty text-lc-fog";

/**
 * The creators' totals (views, creators, languages) and a card per creator with each of their videos, most watched
 * first. A video on one platform is a row that opens it in a new tab; a video on several has a link to each.
 */
export function CreatorList({ creators }: { creators: Creator[] }) {
  const totals: [label: string, value: string][] = [
    ["Views", compactCount(creators.reduce((n, c) => n + creatorViews(c), 0))],
    ["Creators", String(creators.length)],
    ["Languages", String(languagesOf(creators).size)],
  ];

  return (
    <div className="flex flex-col gap-4">
      <dl className="m-0 grid grid-cols-3 gap-3">
        {totals.map(([label, value]) => (
          <div key={label} className={`${CARD} flex flex-col-reverse justify-end gap-1.5 p-3.5 sm:p-5`}>
            <dt className="lc-row-label m-0 text-[14px]">{label}</dt>
            <dd className="lc-data m-0 text-[24px] leading-none text-lc-chalk sm:text-[30px]">{value}</dd>
          </div>
        ))}
      </dl>

      <ul className="m-0 grid list-none grid-cols-1 gap-3 p-0 md:grid-cols-2 xl:grid-cols-3">
        {creators.map((c) => {
          const platforms = [...new Set(c.videos.map((v) => v.platform))].join(", ");
          return (
            <li key={c.name} className={`${CARD} flex flex-col gap-2 px-4.5 pt-4 pb-1 sm:px-5`}>
              <div className="flex items-baseline justify-between gap-4">
                <h3 translate="no" className="m-0 min-w-0 truncate text-[17px] leading-snug font-semibold text-lc-chalk">
                  {c.name}
                </h3>
                <p className="lc-data m-0 shrink-0 text-[15px] text-lc-chalk">{compactCount(creatorViews(c))} views</p>
              </div>
              <p className="lc-body m-0 text-[14px] text-lc-slate">
                {platforms}
                {c.lang ? (
                  <>
                    {" "}
                    <span aria-hidden>·</span> in {language(c.lang)}
                  </>
                ) : null}
              </p>
              <ul className="m-0 mt-1 flex list-none flex-col p-0">
                {rowsOf(c).map((videos) =>
                  videos.length === 1 ? (
                    <li key={videos[0].url} className="border-t border-lc-line">
                      <a
                        href={videos[0].url}
                        target="_blank"
                        rel="noopener"
                        className="group flex items-start justify-between gap-3 rounded-lc-nub py-3 no-underline"
                      >
                        <span className="flex min-w-0 flex-col gap-1">
                          <span className={`${ROW_TITLE} transition-colors duration-200 group-hover:text-lc-chalk`}>{videos[0].title}</span>
                          <Meta videos={videos} platform />
                        </span>
                        <Icon name="play" className={`mt-0.5 ${CARD_ICON}`} />
                        <span className="sr-only">(opens in a new tab)</span>
                      </a>
                    </li>
                  ) : (
                    <li key={videos[0].url} className="flex flex-col gap-1 border-t border-lc-line py-3">
                      <span className={ROW_TITLE}>{videos[0].title}</span>
                      <Meta videos={videos} platform={false} />
                      <span className="flex flex-wrap gap-x-4 pt-0.5">
                        {videos.map((v) => {
                          const platformLabel = v.stream ? `${v.platform} stream` : v.platform;
                          return (
                            <span key={v.url} className="inline-flex items-baseline gap-1.5 text-[13px]">
                              <a
                                href={v.url}
                                target="_blank"
                                rel="noopener"
                                aria-label={`${platformLabel}: ${videos[0].title} (opens in a new tab)`}
                                className={`inline-flex items-center rounded-lc-nub pointer-coarse:min-h-11 ${TEXT_LINK}`}
                              >
                                {platformLabel}
                              </a>
                              {v.views ? <span className="lc-hint text-[12px]">{compactCount(v.views)}</span> : null}
                            </span>
                          );
                        })}
                      </span>
                    </li>
                  ),
                )}
              </ul>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
