"use client";

import React, { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { LibreCorsaLogo } from "@/components/ui/LibreCorsaLogo";

const SiteNoticeNav = lazy(() => import("./SiteNoticeNav").then((m) => ({ default: m.SiteNoticeNav })));

const FALLBACKS = {
  notFound: {
    title: "Page not found",
    body: "There's nothing at this address. Check the link, or head back to the home page.",
    back: "Back to home",
  },
  error: {
    title: "Something went wrong",
    body: "The page ran into a problem. Reload it, or go back to the home page.",
    back: "Back to home",
  },
} as const;

/**
 * A page that only has something to say (not found, an error): the logo, a title, one line, and the way home. A
 * controller or the keys reach the button as in the game's menus; Start presses it.
 *
 * Kept free of static `use-intl` and `I18nProvider` imports because Next.js attaches root `not-found.tsx` and
 * `error.tsx` to every route's client manifest; when actually mounted, it lazily upgrades copy to the visitor's
 * language.
 */
export function SiteNotice({ notice }: { notice: "notFound" | "error" }) {
  const fallback = FALLBACKS[notice];
  const rootRef = useRef<HTMLElement | null>(null);
  const [copy, setCopy] = useState<{ title: string; body: string; back: string }>(fallback);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const [{ parseInterface, SETTINGS_STORAGE_KEY }, { CATALOGS, loadLocaleNamespaces, PSEUDO_LOCALE, resolveLocale, SOURCE_LOCALE }] =
          await Promise.all([import("@/lib/settings/interface-settings"), import("@/i18n/catalogs")]);
        let choice = "auto";
        try {
          const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
          const json: unknown = raw ? JSON.parse(raw) : null;
          if (json && typeof json === "object") choice = parseInterface((json as { ui?: unknown }).ui).language;
        } catch {
          // Storage unavailable: follow the browser
        }
        const link = new URLSearchParams(location.search).get("lang");
        const browser = navigator.languages?.length ? [...navigator.languages] : navigator.language ? [navigator.language] : [];
        const target =
          link && (link === PSEUDO_LOCALE || link in CATALOGS || link === SOURCE_LOCALE) ? link : resolveLocale(choice, browser);
        if (!live || target === SOURCE_LOCALE) return;
        const loaded = await loadLocaleNamespaces(target, ["home"], {
          home: { notice: { [notice]: { title: fallback.title, body: fallback.body }, back: fallback.back } },
        });
        const localized = loaded.home?.notice;
        if (!live || !localized) return;
        const dir = CATALOGS[target]?.dir ?? "ltr";
        document.documentElement.lang = target;
        document.documentElement.dir = dir;
        setCopy({
          title: localized[notice]?.title?.trim() || fallback.title,
          body: localized[notice]?.body?.trim() || fallback.body,
          back: localized.back?.trim() || fallback.back,
        });
      } catch {
        // Offline or chunk load failure: keep inline English copy
      }
    })();
    return () => {
      live = false;
    };
  }, [fallback, notice]);

  return (
    <main
      ref={rootRef}
      className="flex h-dvh flex-col items-center justify-center gap-10 overflow-y-auto bg-lc-void px-[max(1.5rem,env(safe-area-inset-left))] py-[max(2rem,env(safe-area-inset-top))] text-center text-lc-chalk phone:gap-6"
    >
      <Suspense fallback={null}>
        <SiteNoticeNav rootRef={rootRef} />
      </Suspense>
      <LibreCorsaLogo variant="compact" size="md" />
      <div className="flex max-w-[36rem] flex-col items-center gap-4">
        <h1 className="lc-h1 text-balance">{copy.title}</h1>
        <p className="lc-body m-0 text-[16px] leading-[1.55] text-balance">{copy.body}</p>
      </div>
      <Button href="/" variant="primary" size="lg" data-nav-default>
        {copy.back}
      </Button>
    </main>
  );
}
