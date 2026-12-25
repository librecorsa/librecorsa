import { defineSymbol } from "./define";

/** Discord's face: the two ears and the notch between them, the smile along the bottom, two eyes */
export const Discord = defineSymbol("discord", [
  [
    "path",
    {
      d: "M9 4.5C7.4 4.8 5.9 5.3 4.6 6.1 2.7 9.3 1.9 12.8 2.2 16.5c1.6 1.5 3.3 2.4 5.1 3l1.3-2.3c2.2.7 4.6.7 6.8 0l1.3 2.3c1.8-.6 3.5-1.5 5.1-3 .3-3.7-.5-7.2-2.4-10.4C18.1 5.3 16.6 4.8 15 4.5l-.9 1.8c-1.4-.2-2.8-.2-4.2 0z",
    },
  ],
  ["circle", { cx: 8.8, cy: 12.3, r: 0.9 }],
  ["circle", { cx: 15.2, cy: 12.3, r: 0.9 }],
]);
