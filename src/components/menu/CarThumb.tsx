"use client";

import React, { useEffect, useRef, useState } from "react";
import { resolveLivery } from "@/lib/track-data";
import { carLiveryThumbUrl, carSkinThumbUrl, carThumbUrl, carTakesLivery, type CarDefinition, type CarId } from "@/lib/cars/car-registry";
import { useCarSkinId } from "@/lib/cars/car-skins";
import { Skeleton } from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import { withBasePath } from "@/lib/base-path";

/**
 * The car's picture (`npm run car-thumbs`), showing the active livery or mod skin when available and falling back
 * smoothly to the car's default thumb (`carThumbUrl`) for custom paint or missing hosted variant files. Keeps the
 * previously loaded image visible for the same car while a newly picked livery/skin image loads so there is no flicker.
 */
export const CarThumb: React.FC<{
  car: CarDefinition;
  /** Active procedural livery id for cars that take liveries (`lc26`) */
  liveryId?: string | null;
  /** Explicit skin id override; defaults to the car's active skin from `useCarSkinId` */
  skinId?: string | null;
  className?: string;
}> = ({ car, liveryId, skinId, className = "" }) => {
  const storedSkinId = useCarSkinId(car.id);
  const effectiveSkinId = skinId ?? storedSkinId;
  const fallbackSrc = withBasePath(carThumbUrl(car.id));
  const resolvedLivery =
    liveryId && liveryId !== "custom" && carTakesLivery(car.id) ? resolveLivery(liveryId, undefined, car.id) : null;
  const variantUrl =
    liveryId && liveryId !== "custom" && carTakesLivery(car.id)
      ? resolvedLivery?.id === liveryId && resolvedLivery.thumbUrl
        ? resolvedLivery.thumbUrl
        : carLiveryThumbUrl(car.id, liveryId)
      : effectiveSkinId && car.skins?.length
        ? carSkinThumbUrl(car.id, effectiveSkinId)
        : null;
  const desiredSrc = variantUrl ? withBasePath(variantUrl) : fallbackSrc;

  // `fresh`: the picture came in over the skeleton (it fades in as it lands), not over another picture of the car
  const [loaded, setLoaded] = useState<{ carId: CarId; src: string; fresh: boolean } | null>(null);
  const [fallbackFor, setFallbackFor] = useState<string | null>(null);
  const [failedFor, setFailedFor] = useState<string | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const shownSrc = loaded?.carId === car.id ? loaded.src : null;
  const targetSrc = fallbackFor === desiredSrc ? fallbackSrc : desiredSrc;
  const targetFailed = failedFor === targetSrc;
  const ready = shownSrc === targetSrc;
  const land = (src: string) => setLoaded((prev) => ({ carId: car.id, src, fresh: !prev || prev.carId !== car.id }));

  useEffect(() => {
    const el = imgRef.current;
    // Already decoded (the browser's cache): there at once, nothing to fade
    if (el && el.complete && el.naturalWidth > 0 && shownSrc !== targetSrc) {
      setLoaded({ carId: car.id, src: targetSrc, fresh: false });
    }
  }, [car.id, shownSrc, targetSrc]);

  return (
    <>
      {/* Loading: the skeleton; no picture to load (a car whose files are not here): the car icon, not a grey box */}
      {!shownSrc && !targetFailed ? <Skeleton className="absolute inset-3" /> : null}
      {!shownSrc && targetFailed ? (
        <span aria-hidden className="absolute inset-3 flex items-center justify-center rounded-lc-tile bg-lc-titanium/40 text-lc-dim">
          <Icon name="car" size="lg" />
        </span>
      ) : null}
      {shownSrc && !ready ? (
        <img
          src={shownSrc}
          alt={car.title}
          width={640}
          height={360}
          decoding="async"
          draggable={false}
          className={`pointer-events-none relative object-contain select-none ${className}`}
        />
      ) : null}
      {targetFailed ? null : (
        // A plain img: a static file the export serves as is (next/image would need a loader for it)
        <img
          ref={imgRef}
          key={targetSrc}
          src={targetSrc}
          alt={car.title}
          width={640}
          height={360}
          loading={shownSrc ? "eager" : "lazy"}
          decoding="async"
          draggable={false}
          onLoad={() => land(targetSrc)}
          onError={() => {
            if (targetSrc !== fallbackSrc) setFallbackFor(desiredSrc);
            else setFailedFor(targetSrc);
          }}
          // Landing over the skeleton it fades up in place (an animation: the tile's own transition is its lean-in)
          className={`pointer-events-none object-contain select-none ${ready ? `relative ${loaded?.fresh ? "lc-arrive" : ""}` : "absolute inset-0 opacity-0"} ${className}`}
        />
      )}
    </>
  );
};
