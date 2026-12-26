import { useRef } from "react";

/**
 * A button that acts as the finger lands: with a thumb on a pedal, the second finger's tap gets no click. The click a
 * single finger's tap does get is not a second press, and a click with no press before it (a keyboard, a screen reader)
 * acts too. Nothing beneath the button hears the press
 */
export function usePress(act: () => void) {
  const pointed = useRef(false);
  return {
    onPointerDown: (e: React.PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
      pointed.current = true;
      act();
    },
    onKeyDown: () => {
      pointed.current = false;
    },
    onClick: () => {
      if (!pointed.current) act();
      pointed.current = false;
    },
  };
}
