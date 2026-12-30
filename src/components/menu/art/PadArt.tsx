"use client";

import React from "react";
import { useTranslations } from "use-intl/react";
import { cx } from "@/components/ui/styles";
import { tokenColor } from "@/components/ui/token-color";
import { PAD_BUTTON_NAMES, type PadFamily } from "../input-mode";

/** Button state on the drawing: pressed on the pad, picked in the list, one the player drives with, or at rest */
export type PadLook = "pressed" | "picked" | "drives" | "rest";

type At = readonly [x: number, y: number];
/** A controller in one 1117 x 892 frame: its body back to front, a path per button, and where its round parts sit */
interface PadDrawing {
  shell: readonly { d: string; tone: "line" | "titanium" | "well" }[];
  /** Standard-mapping buttons drawn as paths, the ones behind the body first */
  behind: Readonly<Record<number, string>>;
  buttons: Readonly<Record<number, string>>;
  /** A, B, X, Y (cross, circle, square, triangle) */
  face: readonly [At, At, At, At];
  sticks: readonly [left: At, right: At];
  home: At;
}

/**
 * The DualSense: outlines from dualsense-tester by Xuezhou Dai (daidr), MIT, see THIRD_PARTY_NOTICES.md. Changed for
 * LibreCorsa: filled in the menu's tones, every button on its own, without the PlayStation logo and the printed icons.
 */
const DUALSENSE: PadDrawing = {
  shell: [
    { d: "M101,881.7c8.6,1.6 62.4,4.1 68.4,-3.2c33.9,-40.8 69.5,-154.2 85.4,-196.1c9.8,-25.8 35.4,-37.9 67.5,-40.7c30.6,13.6 45.1,14 96.7,3.6l280.2,0c51.6,10.4 66.1,10 96.7,-3.6c32.1,2.8 57.7,14.9 67.5,40.7c15.9,41.9 51.5,155.3 85.4,196.1c6,7.2 59.8,4.8 68.4,3.2L880 200Q558 100 238 200Z", tone: "titanium" },
    { d: "M296.7,193.1c-5.5,-26 -25.7,-37.8 -62.3,-33.9c-40.7,4.3 -79.8,11.9 -115.4,22.3c-11.9,3.5 -23.5,8.3 -28.4,18.7c-91,193 -106.8,408.8 -55.9,643.1c2.9,13.6 9,24.2 21.1,32.1c5.8,3.8 12.6,7.1 21.9,9.4c21.6,5.5 31,-9.9 33.6,-23.8c33.4,-178.8 88.7,-342.3 191.7,-450.2c9.3,-9.8 18.2,-31.7 20.6,-51.7c1,-7.9 0.5,-15.3 -0.5,-22c-6.1,-44.4 -16.5,-96.9 -26.4,-144Z", tone: "line" },
    { d: "M820.7,193.1c5.5,-26 25.7,-37.8 62.3,-33.9c40.7,4.3 79.8,11.9 115.4,22.3c11.9,3.5 23.5,8.3 28.4,18.7c91,193 106.8,408.8 55.9,643.1c-2.9,13.6 -9,24.2 -21.1,32.1c-5.8,3.8 -12.6,7.1 -21.9,9.4c-21.6,5.5 -31,-9.9 -33.6,-23.8c-33.4,-178.8 -88.7,-342.3 -191.7,-450.2c-9.3,-9.8 -18.2,-31.7 -20.6,-51.7c-1,-7.9 -0.5,-15.3 0.5,-22c6.1,-44.4 16.5,-96.9 26.4,-144Z", tone: "line" },
    { d: "M559.1,143c0,0 158.5,-0.8 226.6,15.5c12.4,3 21.2,14.5 19.5,24.6c-8.9,51.2 -20.4,109 -30.5,160c-8,40.2 -40.9,53.8 -68.4,53.7c-27.5,-0.1 -147.1,-0.6 -147.1,-0.6c0,0 -119.5,0.4 -147.1,0.6c-27.5,0.1 -60.4,-13.5 -68.4,-53.7c-10.2,-51 -21.6,-108.8 -30.5,-160c-1.8,-10.1 7,-21.7 19.5,-24.6c68,-16.3 226.6,-15.5 226.6,-15.5Z", tone: "well" },
    { d: "M590.1,591.3c0,-3.7 -3,-6.7 -6.7,-6.7c-11.9,0 -36.7,0 -48.6,0c-3.7,0 -6.7,3 -6.7,6.7c0,0 0,0 0,0c0,3.7 3,6.7 6.7,6.7c11.9,-0 36.7,-0 48.6,0c3.7,-0 6.7,-3 6.7,-6.7c0,-0 0,-0 0,-0Z", tone: "well" },
  ],
  behind: {
    6: "M252.2,116.8l-114.2,0c-12.3,0 1.2,-110.9 78.9,-110.9c37.3,-0 51.8,110.9 35.3,110.9Z",
    7: "M866.5,116.8l114.2,0c12.3,0 -1.2,-110.9 -78.9,-110.9c-37.3,-0 -51.8,110.9 -35.3,110.9Z",
    4: "M122.5,180.5c0.7,-29.2 151.7,-71.6 148.1,-18.5c-9.5,-3.4 -21.6,-4.4 -36.2,-2.8c-39.4,4.2 -77.2,11.4 -111.9,21.3Z",
    5: "M995.7,180.4c-0.7,-29.2 -151.7,-71.6 -148.1,-18.5c9.5,-3.4 21.6,-4.4 36.2,-2.8c39.4,4.2 77.2,11.4 111.9,21.3Z",
  },
  buttons: {
    8: "M281.1,206.3l6.4,31.9c0,-0 2.6,11.9 -11.7,14.7c-14.3,2.8 -16.5,-9.1 -16.5,-9.1l-6.4,-32.1c0,-0 -2.6,-11.9 11.7,-14.6c14.3,-2.8 16.5,9.2 16.5,9.2Z",
    9: "M839.1,206.3l-6.4,31.9c0,-0 -2.6,11.9 11.7,14.7c14.3,2.8 16.5,-9.1 16.5,-9.1l6.4,-32.1c0,-0 2.6,-11.9 -11.7,-14.6c-14.3,-2.8 -16.5,9.2 -16.5,9.2Z",
    12: "M213.5,272c0,-11.2 -9.1,-20.3 -20.3,-20.3l-28.9,0c-11.2,-0 -20.3,9.1 -20.3,20.3l0,24.3c0,6.3 2.4,12.3 6.7,16.9c6.9,7.3 17.3,18.4 23.4,24.8c1.2,1.3 2.9,2 4.7,2c1.8,-0 3.5,-0.7 4.7,-2c6,-6.4 16.5,-17.5 23.4,-24.8c4.3,-4.6 6.7,-10.6 6.7,-16.9c0,-6.8 0,-16 0,-24.3Z",
    13: "M213.5,443.1c0,11.2 -9.1,20.3 -20.3,20.3l-28.9,0c-11.2,-0 -20.3,-9.1 -20.3,-20.3l0,-24.1c0,-6.4 2.5,-12.6 7,-17.2c6.9,-7.1 17.2,-17.8 23.2,-23.9c1.2,-1.3 2.9,-2 4.6,-2c1.7,0 3.4,0.7 4.6,2c5.9,6.1 16.3,16.8 23.2,23.9c4.5,4.6 7,10.8 7,17.2c0,6.7 0,15.9 0,24.1Z",
    14: "M93.7,322.3c-11.2,0 -20.3,9.1 -20.3,20.3l0,28.9c0,11.2 9.1,20.3 20.3,20.3l24.3,0c6.3,0 12.3,-2.4 16.9,-6.7c7.1,-6.6 17.7,-16.7 23.9,-22.4c1.3,-1.2 2,-2.9 2,-4.6c0,-1.7 -0.7,-3.4 -1.9,-4.7c-6.1,-6.1 -16.8,-16.8 -23.9,-23.9c-4.6,-4.6 -10.9,-7.2 -17.4,-7.2c-6.7,0 -15.8,0 -23.9,0Z",
    15: "M263.8,322.3c11.2,0 20.3,9.1 20.3,20.3l0,28.9c0,11.2 -9.1,20.3 -20.3,20.3l-24.3,0c-6.3,0 -12.3,-2.4 -16.9,-6.7c-7.1,-6.6 -17.7,-16.7 -23.9,-22.4c-1.3,-1.2 -2,-2.9 -2,-4.6c0,-1.7 0.7,-3.4 1.9,-4.7c6.1,-6.1 16.8,-16.8 23.9,-23.9c4.6,-4.6 10.9,-7.2 17.4,-7.2c6.7,0 15.8,0 23.9,0Z",
  },
  face: [[934.1, 428.1], [1004.1, 358.1], [864.1, 358.1], [934.1, 288.1]],
  sticks: [[351.8, 528.5], [763.5, 528.5]],
  home: [559, 516],
};

/** An Xbox pad, drawn for LibreCorsa: also what any other pad looks like */
const XBOX: PadDrawing = {
  shell: [
    {
      d: "M558 176C650 176 706 166 764 158C826 150 866 168 894 214C946 300 1014 452 1050 606C1076 718 1082 806 1040 848C1004 884 950 868 906 814C870 770 838 716 802 682C780 662 756 654 724 654H392C360 654 336 662 314 682C278 716 246 770 210 814C166 868 112 884 76 848C34 806 40 718 66 606C102 452 170 300 222 214C250 168 290 150 352 158C410 166 466 176 558 176Z",
      tone: "line",
    },
    // The grips, a tone down
    { d: "M168 322C122 422 88 512 66 606C40 718 34 806 76 848C112 884 166 868 210 814C246 770 278 716 314 682C236 610 188 470 168 322Z", tone: "titanium" },
    { d: "M948 322C994 422 1028 512 1050 606C1076 718 1082 806 1040 848C1004 884 950 868 906 814C870 770 838 716 802 682C880 610 928 470 948 322Z", tone: "titanium" },
    // The dish the D-pad sits in
    { d: "M345 512a88 88 0 1 0 176 0a88 88 0 1 0 -176 0Z", tone: "titanium" },
    { d: "M534 386H582Q594 386 594 398T582 410H534Q522 410 522 398T534 386Z", tone: "well" },
  ],
  behind: {
    6: "M232 128C236 66 270 18 324 18C372 18 390 66 392 128Z",
    7: "M884 128C880 66 846 18 792 18C744 18 726 66 724 128Z",
    4: "M206 232C214 160 262 126 330 126C382 126 420 136 448 146V186C380 186 280 190 206 232Z",
    5: "M910 232C902 160 854 126 786 126C734 126 696 136 668 146V186C736 186 836 190 910 232Z",
  },
  buttons: {
    8: "M470 322a22 22 0 1 0 44 0a22 22 0 1 0 -44 0Z",
    9: "M602 322a22 22 0 1 0 44 0a22 22 0 1 0 -44 0Z",
    12: "M409 486V450Q409 440 419 440H447Q457 440 457 450V486L433 508Z",
    13: "M409 538V574Q409 584 419 584H447Q457 584 457 574V538L433 516Z",
    14: "M407 488H371Q361 488 361 498V526Q361 536 371 536H407L429 512Z",
    15: "M459 488H495Q505 488 505 498V526Q505 536 495 536H459L437 512Z",
  },
  face: [[806, 396], [876, 326], [736, 326], [806, 256]],
  sticks: [[310, 326], [683, 512]],
  home: [558, 240],
};

const DRAWING = (family: PadFamily) => (family === "playstation" ? DUALSENSE : XBOX);

/** PlayStation face symbols drawn as shapes, so they look the same in every font */
const PS_SYMBOL = ["M-15 -15L15 15M15 -15L-15 15", "M-17 0a17 17 0 1 0 34 0a17 17 0 1 0 -34 0Z", "M-15 -15H15V15H-15Z", "M0 -18L19 14H-19Z"];

/** The controller as drawn: the buttons as `look` says, the sticks where `axes` has them */
export const PadArt: React.FC<{ family: PadFamily; look: (button: number) => PadLook; axes: readonly number[]; className?: string }> = ({ family, look, axes, className = "h-auto" }) => {
  const tx = useTranslations("setup.padMap");
  const pad = DRAWING(family);
  // The colours are read where it draws (tokens follow the page)
  const edge = tokenColor("dim");
  const part = (button: number, rest: "well" | "titanium" = "well") => {
    const l = look(button);
    return {
      fill: tokenColor(l === "pressed" ? "volt" : l === "drives" ? "chalk" : rest),
      stroke: l === "rest" ? edge : tokenColor(l === "drives" ? "chalk" : "volt"),
      strokeWidth: l === "rest" ? 4 : 8,
    };
  };
  const paths = (of: Readonly<Record<number, string>>, rest?: "titanium") => Object.entries(of).map(([b, d]) => <path key={b} d={d} {...part(Number(b), rest)} />);

  return (
    <svg viewBox="0 0 1117 892" className={cx("block w-full", className)} role="img" aria-label={tx("controller")} strokeLinejoin="round" strokeLinecap="round">
      {paths(pad.behind, "titanium")}
      {pad.shell.map(({ d, tone }) => (
        <path key={d} d={d} fill={tokenColor(tone)} stroke={edge} strokeWidth={4} />
      ))}
      <circle cx={pad.home[0]} cy={pad.home[1]} r={family === "playstation" ? 26 : 34} fill={tokenColor("well")} stroke={edge} strokeWidth={4} />
      {paths(pad.buttons)}
      {pad.sticks.map(([x, y], i) => {
        const l = look(10 + i);
        return (
          <g key={x}>
            <circle cx={x} cy={y} r={84} fill={tokenColor("void")} stroke={edge} strokeWidth={4} />
            <g transform={`translate(${x + (axes[i * 2] ?? 0) * 24} ${y + (axes[i * 2 + 1] ?? 0) * 24})`}>
              <circle r={58} {...part(10 + i)} />
              <circle r={40} fill="none" stroke={l === "rest" || l === "picked" ? edge : tokenColor("void")} strokeWidth={5} />
            </g>
          </g>
        );
      })}
      {pad.face.map(([x, y], b) => {
        const l = look(b);
        const ink = tokenColor(l === "pressed" || l === "drives" ? "void" : "chalk");
        return (
          <g key={PAD_BUTTON_NAMES.xbox[b]} transform={`translate(${x} ${y})`}>
            <circle r={35} {...part(b)} />
            {family === "playstation" ? (
              <path d={PS_SYMBOL[b]} fill="none" stroke={ink} strokeWidth={6} />
            ) : (
              <text y={15} textAnchor="middle" fontSize={42} fontWeight={800} fill={ink} fontFamily="inherit">
                {PAD_BUTTON_NAMES.xbox[b]}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
};
