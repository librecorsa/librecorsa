import { Suspense } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CareerBoardKitClient } from "./CareerBoardKitClient";

export const metadata: Metadata = {
  title: "Career board kit",
  robots: { index: false, follow: false },
};

/** Development-only preview of CareerBoard in every state, from fixtures (no network). */
export default function CareerBoardKitPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <Suspense fallback={null}>
      <CareerBoardKitClient />
    </Suspense>
  );
}
