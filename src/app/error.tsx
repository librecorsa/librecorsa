"use client";

import { lazy, Suspense, useEffect } from "react";

const SiteNotice = lazy(() => import("@/components/home/SiteNotice").then((m) => ({ default: m.SiteNotice })));

/** A page around the game that failed while drawing (the game's own failures go to play/error.tsx) */
export default function SiteError({ error }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <Suspense fallback={null}>
      <SiteNotice notice="error" />
    </Suspense>
  );
}
