import { Suspense } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { HillKitClient } from "./HillKitClient";

export const metadata: Metadata = {
  title: "Hill climb weekend kit",
  robots: { index: false, follow: false },
};

/** Development-only preview of the hill climb weekend's screens and HUD parts, on made-up times. */
export default function HillKitPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <Suspense fallback={null}>
      <HillKitClient />
    </Suspense>
  );
}
