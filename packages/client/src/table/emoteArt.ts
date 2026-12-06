/**
 * How an emote is drawn: the sender's face (`avatarArt.ts`) with the emote's
 * expression (`emotes.ts`), its hands and props, in a 132 by 130 view around the
 * 100-unit tile, so steam and confetti have room above and beside it. Pure: it
 * returns the drawing as data, which `EmoteFace.tsx` renders.
 *
 * A port of the approved "Soft Avatar Sheet" (December 2026), as `avatarArt.ts`
 * is. While it plays, the moving parts carry `emote-m-*` (the whole) and
 * `emote-p-*` (a part) classes, whose animations are in `index.css` with the
 * sheet's timings; a still face (the picker's) carries none and shows every part
 * where it rests, which is also where each animation ends.
 *
 * Hands are each one outline: nothing moves inside a hand, so a fist and its
 * thumb, or a palm and its fingers, are a single shape with creases drawn on.
 * Each is drawn in a local box: the wrist at (0, 0), fingers up (-y).
 */
import type { Avatar } from "@hf/shared";
import {
  FACES,
  HEART,
  cls,
  colors,
  composeFace,
  jawStretch,
  lightDefs,
  mix,
  tile,
  type Expression,
  type Paint,
} from "../profile/avatarArt";
import { Bld, el, grp, n, type SvgNode } from "../profile/svgNode";
import { EMOTES, emoteFace, type EmoteExtra, type EmoteId } from "./emotes";

const TEAR = "#60a5fa";
const TEAR_EDGE = "#1d4ed8";
/** A drop, point up, about its middle: tears and sweat. */
const DROP = "M0 -5 Q3.6 -0.6 3.6 1.6 A3.6 3.6 0 0 1 -3.6 1.6 Q-3.6 -0.6 0 -5Z";

/** A thumbs-up fist rising on its forearm, sleeve at the cuff. */
function thumbHand(b: Bld, T: string, c: Paint): void {
  const crease = { stroke: c.sh, "stroke-width": 1.3, fill: "none", "stroke-linecap": "round" };
  b.add("path", {
    d: "M-6.4 44 L-6.4 2.6 Q-9.6 1.2 -9.6 -4 L-9.6 -21.2 Q-9.6 -25.6 -6 -25.6 Q-2.4 -25.6 -2.4 -21.2 L-2.4 -17.6 L3.4 -17.6 Q9.6 -17.6 9.6 -11.4 L9.6 -5.2 Q9.6 1.4 6.4 2.6 L6.4 44 Z",
    fill: c.skin,
    transform: T,
  });
  // Where the thumb meets the fist, and the curled fingers.
  b.add("path", { d: "M-2.4 -17.4 Q-4.6 -14.6 -9.2 -15.6", transform: T, ...crease });
  b.add("path", { d: "M1 -11.6 H7.6 M1 -7.2 H7.6 M1 -2.9 H6.6", transform: T, ...crease });
  b.add("path", {
    d: "M-8.6 -24 Q-6 -25 -3.4 -24",
    stroke: "#fff",
    "stroke-width": 0.9,
    opacity: 0.35,
    fill: "none",
    "stroke-linecap": "round",
    transform: T,
  });
  b.add("path", { d: "M-8.6 12 Q0 9.6 8.6 12 L8.6 48 L-8.6 48 Z", fill: c.outfit, transform: T });
}

/** A sleeve over a forearm, from `y` down, `hw` either side of it. */
function cuff(b: Bld, T: string, c: Paint, y: number, hw: number, len = 60): void {
  b.add("path", {
    d: `M${-hw} ${y + 1.6} Q0 ${y - 0.8} ${hw} ${y + 1.6} L${hw} ${len} L${-hw} ${len} Z`,
    fill: c.outfit,
    transform: T,
  });
  b.add("path", {
    d: `M${-hw} ${y + 1.6} Q0 ${y - 0.8} ${hw} ${y + 1.6} L${hw} ${y + 5.4} Q0 ${y + 3} ${-hw} ${y + 5.4} Z`,
    fill: mix(c.outfit, "#000000", 0.22),
    transform: T,
  });
}

/**
 * The nose-picking hand (the back of the fist to us): the forearm, a plain
 * rounded fist and the little finger up from the fist's inner edge are one
 * outline. No thumb shows; two short creases mark the curled fingers. It casts a
 * soft shadow on the face behind it (skin on skin needs the edge).
 */
function pinkyHand(b: Bld, T: string, c: Paint): void {
  const crease = {
    stroke: c.sh,
    "stroke-width": 1.2,
    fill: "none",
    "stroke-linecap": "round",
    transform: T,
  };
  b.add("path", {
    d: "M-6 60 L-6 2.4 Q-9.6 1 -9.6 -4 L-9.6 -22.2 Q-9.6 -24.2 -7.6 -24.2 Q-5.6 -24.2 -5.6 -22.2 L-5.6 -16.6 Q-4.2 -18.8 -0.6 -18.8 L4.4 -18.8 Q10 -18.8 10 -13.2 L10 -5 Q10 1.2 6 2.4 L6 60 Z",
    fill: c.skin,
    transform: T,
    filter: `url(#${c.id}s)`,
  });
  b.add("path", {
    d: "M-0.4 -18.4 V-14.8 M4.6 -18.4 V-14.8 M-5.6 -16.4 Q-5.6 -13.2 -7.6 -12.2",
    ...crease,
  });
  cuff(b, T, c, 3.4, 7.6);
}

/**
 * A flat open hand held palm up like a little tray, fingers together and
 * pointing outward (+x), the thumb up at the wrist: hand and forearm are one
 * outline.
 */
function trayHand(b: Bld, T: string, c: Paint): void {
  b.add("path", {
    d: "M-4.6 44 L-4.6 1 Q-6 -3 -4.6 -6.4 Q-5 -10.6 -2.4 -11.8 Q0.4 -12.6 1.8 -9.8 L2.4 -8.6 Q10 -10.6 16.6 -10.8 Q21.2 -10.8 21.2 -6.4 Q21.2 -2.2 16.8 -1.4 Q11 -0.2 6.6 2.6 Q4.8 3.6 4.6 6 L4.6 44 Z",
    fill: c.skin,
    transform: T,
  });
  b.add("path", {
    d: "M3.2 -7.6 Q10 -9.8 16.6 -10 Q20.2 -10 20.4 -6.6 Q12 -6.2 4.8 -3.6 Q3.2 -5.2 3.2 -7.6Z",
    fill: "#ffffff",
    opacity: 0.2,
    transform: T,
  });
  b.add("path", {
    d: "M12.4 -8 Q16.4 -8.8 19.8 -8.6 M12 -6.2 Q16.4 -7 20.2 -6.8 M2.4 -8.6 Q2.6 -5.4 5 -3.8",
    stroke: c.sh,
    "stroke-width": 0.9,
    fill: "none",
    "stroke-linecap": "round",
    transform: T,
  });
  cuff(b, T, c, 6.4, 5.9);
}

/**
 * A flat hand held palm up, no thumb showing: the fingers fan outward (+x) and
 * curl up at the tips, clawing at the air. Forearm, palm and the four fingers
 * are one outline.
 */
function clawHand(b: Bld, T: string, c: Paint): void {
  const PC = [4.6, -5.6] as const;
  const RX = 8.6;
  const RY = 6.2;
  const CURL = 60;
  // Each finger: its angle off +x (degrees, up), its length, its half-width at the base.
  const FAN = [
    [94, 6.6, 2.2],
    [67, 8.4, 2.3],
    [40, 8.8, 2.3],
    [12, 7.8, 2.2],
  ] as const;
  type P = readonly [number, number];
  const pt = (q: P) => `${n(q[0])} ${n(q[1])}`;
  const dir = (deg: number): P => {
    const t = (deg * Math.PI) / 180;
    return [Math.cos(t), -Math.sin(t)];
  };
  const at = (p: P, u: P, k: number): P => [p[0] + u[0] * k, p[1] + u[1] * k];
  let d = "M-4.8 44 L-4.8 0.6 Q-5.6 -3.6 -4 -6.6";
  let creases = "";
  for (const [angle, len, r] of FAN) {
    const u = dir(angle);
    const u2 = dir(angle + CURL);
    const nA = dir(angle + 90);
    const nM = dir(angle + 90 + CURL / 2);
    const nB = dir(angle + 90 + CURL);
    const rt = r * 0.8;
    const k = 1 / Math.cos(((CURL / 2) * Math.PI) / 180);
    const B: P = [PC[0] + RX * u[0], PC[1] + RY * u[1]];
    const C = at(B, u, len * 0.62);
    const E = at(C, u2, len * 0.5);
    d +=
      ` L${pt(at(B, nA, r))} Q${pt(at(C, nM, ((r + rt) / 2) * k * 0.86))} ${pt(at(E, nB, rt))}` +
      ` A${n(rt)} ${n(rt)} 0 0 1 ${pt(at(E, nB, -rt))}` +
      ` Q${pt(at(C, nM, (-(r + rt) / 2) * k))} ${pt(at(B, nA, -r))}`;
    creases += `M${pt(at(at(B, u, 0.6), nA, r * 0.7))} L${pt(at(at(B, u, 0.6), nA, -r * 0.7))} `;
  }
  d += " Q12.4 -1.4 7 1.6 Q4.9 2.8 4.8 5 L4.8 44 Z";
  b.add("path", { d, fill: c.skin, transform: T });
  b.add("path", {
    d: `${creases}M-1.6 -4.6 Q4 -1.6 9.6 -5`,
    stroke: c.sh,
    "stroke-width": 0.9,
    fill: "none",
    "stroke-linecap": "round",
    transform: T,
  });
  cuff(b, T, c, 6.2, 5.9);
}

/** Confetti above and beside the tile: where each piece sits, its color and turn. */
const CONFETTI: readonly (readonly [number, number, string, number])[] = [
  [-8, -6, "#facc15", 20],
  [6, -16, "#f43f5e", -30],
  [22, -20, "#38bdf8", 45],
  [40, -12, "#a3e635", 10],
  [58, -21, "#f97316", -50],
  [76, -14, "#e879f9", 30],
  [94, -18, "#facc15", -15],
  [108, -4, "#38bdf8", 60],
  [-16, 14, "#a3e635", 25],
  [116, 18, "#f43f5e", -40],
  [30, -4, "#e879f9", 70],
  [70, -3, "#facc15", -65],
];
/** Confetti that falls inside the tile, beside the face, so the small sizes show it too. */
const CONFETTI_IN: readonly (readonly [number, number, string, number])[] = [
  [11, 22, "#f43f5e", 35],
  [22, 9, "#38bdf8", -20],
  [88, 14, "#a3e635", 50],
  [79, 30, "#e879f9", -35],
  [13, 47, "#facc15", -55],
  [89, 46, "#f97316", 20],
  [17, 68, "#a3e635", 70],
  [86, 75, "#facc15", -10],
  [36, 7, "#f97316", 15],
  [72, 9, "#facc15", 65],
];

/** The emote's view box: room above and beside the 100-unit tile. */
export const EMOTE_VIEW_BOX = "-16 -24 132 130";

/**
 * The emote `emoteId` on `avatar`'s face: the children of an
 * `<svg viewBox={EMOTE_VIEW_BOX}>`. `anim` gives the moving parts their classes
 * (the emote playing); without it the face is the still picture. `id` prefixes
 * its clip, gradient and filter ids, which must be unique on the page.
 */
export function emoteArt(avatar: Avatar, emoteId: EmoteId, anim: boolean, id: string): SvgNode[] {
  const e = EMOTES[emoteId];
  const has = (x: EmoteExtra) => e.extras.includes(x);
  const face = emoteFace(avatar, emoteId);
  const c = colors(face, id, anim);
  const ex: Expression = {
    eyes: e.eyes === "own" ? face.eyes : e.eyes,
    mouth: e.mouth,
    brows: !!(e.browRot || e.browLift),
    jaw: e.jaw ?? 0,
    noNose: !!e.noNose,
    browRot: e.browRot ?? 0,
    browShape: e.browShape,
    browLift: e.browLift ?? (e.eyes === "own" ? 0 : -1.8),
    onFace(b, c2, fid) {
      if (has("blush")) {
        for (const x of [35.5, 64.5]) {
          b.add("ellipse", { cx: x, cy: 58, rx: 5, ry: 3, fill: "#ff5a6e", opacity: 0.32 });
        }
      }
      if (has("flush")) {
        b.push(
          grp("g", { "clip-path": `url(#${fid}h)` }, [
            el("rect", {
              class: cls(c2, "emote-p-flush"),
              x: 20,
              y: 18,
              width: 60,
              height: 60,
              fill: "#dc2626",
              opacity: 0.36,
            }),
          ]),
        );
      }
      if (has("tear-streams")) {
        b.add("path", {
          class: anim ? "emote-p-stream" : undefined,
          d: "M37.5 53 q-1.6 9 -3.6 22 M62.5 53 q1.6 9 3.6 22",
          stroke: TEAR,
          "stroke-width": 3.4,
          opacity: 0.85,
          fill: "none",
          "stroke-linecap": "round",
        });
      }
    },
    overFace(b, c2) {
      if (has("party-hat")) {
        // Tipped to one side and kept inside the tile, so the pom is never cut off.
        const hat = new Bld();
        hat.add("path", { d: "M42 22.6 Q53 26.6 64 21 L57 -1 Z", fill: "#7c5cff" });
        for (const [cx, cy, r] of [
          [52, 15, 1.6],
          [56, 8, 1.3],
          [48, 19.4, 1.4],
          [59.4, 16, 1.4],
          [54.6, 21, 1.3],
        ] as const) {
          hat.add("circle", { cx, cy, r, fill: "#ffd23f" });
        }
        hat.add("path", {
          d: "M41.6 22.4 Q53 27 64.4 20.8",
          stroke: "#ffd23f",
          "stroke-width": 2.2,
          fill: "none",
          "stroke-linecap": "round",
        });
        hat.add("circle", { cx: 57, cy: -1.6, r: 3.4, fill: "#ffd23f" });
        b.push(
          grp(
            "g",
            { transform: "rotate(9 53 23) translate(53 23) scale(0.8) translate(-53 -23)" },
            hat.out,
          ),
        );
      }
      if (has("horn")) {
        b.push(
          grp("g", { class: cls(c2, "emote-p-horn") }, [
            el("path", { d: "M51 63 L60 61.2 L60.6 65 L51.4 65.4 Z", fill: "#ff5d8f" }),
            el("rect", { x: 60, y: 60.4, width: 20, height: 5.6, fill: "#ffd23f" }),
            el("path", {
              d: "M64 60.6 v5.2 M68 60.6 v5.2 M72 60.6 v5.2 M76 60.6 v5.2",
              stroke: "#ff5d8f",
              "stroke-width": 1.2,
            }),
            el("circle", {
              cx: 80.6,
              cy: 63.2,
              r: 3,
              fill: "#ffd23f",
              stroke: "#ff5d8f",
              "stroke-width": 1,
            }),
          ]),
        );
      }
      if (has("kiss-heart")) {
        b.push(
          grp("g", { class: cls(c2, "emote-p-heart") }, [
            el("path", {
              d: HEART,
              fill: "#f0466b",
              stroke: "#c41d48",
              "stroke-width": 0.6,
              transform: "translate(65 56) rotate(15) scale(1.15)",
            }),
          ]),
        );
      }
      if (has("joy-tears")) {
        for (const [name, x, turn] of [
          ["emote-p-joyl", 28.6, 55],
          ["emote-p-joyr", 71.4, -55],
        ] as const) {
          const T = `translate(${x} 52.5) rotate(${turn}) scale(1.55)`;
          b.push(
            grp("g", { class: cls(c2, name) }, [
              el("path", {
                d: DROP,
                transform: T,
                fill: TEAR,
                stroke: TEAR_EDGE,
                "stroke-width": 0.5,
              }),
              el("ellipse", {
                cx: 0,
                cy: 1.4,
                rx: 0.9,
                ry: 1.3,
                fill: "#fff",
                opacity: 0.7,
                transform: `${T} translate(-1.2 0)`,
              }),
            ]),
          );
        }
      }
      if (has("sweat")) {
        b.push(
          grp("g", { class: cls(c2, "emote-p-sweat") }, [
            el("path", {
              d: DROP,
              transform: "translate(69 31) scale(1.15)",
              fill: "#93c5fd",
              stroke: TEAR_EDGE,
              "stroke-width": 0.6,
            }),
          ]),
        );
      }
      if (has("sunglasses")) {
        b.push(
          grp("g", { class: cls(c2, "emote-p-drop") }, [
            el("rect", { x: 30.5, y: 42.5, width: 18, height: 12, rx: 5, fill: "#0f172a" }),
            el("rect", { x: 51.5, y: 42.5, width: 18, height: 12, rx: 5, fill: "#0f172a" }),
            el("path", {
              d: "M48.5 46 Q50 44.6 51.5 46 M30.5 46 L27 45 M69.5 46 L73 45",
              stroke: "#0f172a",
              "stroke-width": 2.2,
              fill: "none",
              "stroke-linecap": "round",
            }),
            el("path", {
              d: "M33.5 45.6 l4.2 0 M54.5 45.6 l4.2 0",
              stroke: "#fff",
              "stroke-width": 1,
              opacity: 0.75,
              "stroke-linecap": "round",
            }),
          ]),
        );
      }
    },
  };
  // Layers, back to front: the bust, `arms` (hands over it), `over` (drawn over
  // the hands, moving on its own).
  const main = new Bld();
  const arms = new Bld();
  const over = new Bld();
  composeFace(main, face, ex, id, c);
  let shift = 0;
  // Thumbs-up: the fist rises from below the tile with the thumb on the outside edge.
  if (has("thumb")) {
    shift = -7;
    thumbHand(arms, "translate(82 89) rotate(-6) scale(-1 1)", c);
  }
  // Picking (after the Barbarian): the forearm up from below, the pinky up the
  // nostril. The nose is drawn over the fingertip, so the finger goes into it.
  if (has("pick")) {
    pinkyHand(arms, "translate(53.7 56.6) rotate(-7) scale(1.16) translate(7.6 24.2)", c);
    over.push(
      grp("g", { class: cls(c, "emote-p-picknose") }, [
        grp("g", { transform: "translate(50 57) scale(1.14) translate(-50 -57)" }, [
          el("path", {
            d: "M43.4 57.3 C43.4 54.6 45.6 53.5 47.2 54.2 C47.6 51.2 52.4 51.2 52.8 54.2 C54.6 53.3 57.4 54.4 57.4 57.5 C57.4 60.4 54.4 60.9 52.6 60.1 C51.2 61 48.8 61 47.4 60.1 C45.8 60.8 43.4 60 43.4 57.3Z",
            fill: mix(c.sh, "#d9584c", 0.3),
          }),
          el("ellipse", {
            cx: 48.6,
            cy: 54.6,
            rx: 2,
            ry: 1.2,
            fill: "#fff",
            opacity: 0.3,
            transform: "rotate(-20 48.6 54.6)",
          }),
          el("ellipse", {
            cx: 46.6,
            cy: 58.4,
            rx: 1.3,
            ry: 0.9,
            fill: mix(c.skin, "#3b1d12", 0.62),
          }),
        ]),
      ]),
    );
  }
  // Shrugging (after the Wizard): a flat hand in each bottom corner, palm up like
  // a tray, fingers out.
  if (has("shrug")) {
    trayHand(arms, "translate(74.5 87.5) rotate(-5) scale(1.08)", c);
    trayHand(arms, "translate(25.5 87.5) rotate(5) scale(-1.08 1.08)", c);
  }
  // Yelling (after the Hog Rider): a hand in each bottom corner, palm up, fingers
  // out and curling up, clawing at the air. Each hand clenches as a whole about
  // its wrist; nothing moves inside it.
  if (has("yell-hands")) {
    for (const [x, y, side] of [
      [76, 90, 1],
      [100 - 76, 90, -1],
    ] as const) {
      const hand = new Bld();
      clawHand(hand, `translate(${x} ${y}) rotate(${6 * side}) scale(${n(1.04 * side)} 1.04)`, c);
      arms.push(
        grp(
          "g",
          {
            class: cls(c, "emote-p-yellgrasp"),
            style: `transform-origin:${x}px ${y}px;--r:${-7 * side}deg`,
          },
          hand.out,
        ),
      );
    }
  }

  const armCls = has("thumb")
    ? cls(c, "emote-p-thumb")
    : has("pick")
      ? cls(c, "emote-p-pick")
      : has("shrug")
        ? cls(c, "emote-p-shrugh")
        : has("yell-hands")
          ? cls(c, "emote-p-yellh")
          : undefined;
  const steam: SvgNode[] = has("steam")
    ? [
        [13, 18, -1],
        [87, 18, 1],
      ].map(([x, y, side]) =>
        grp("g", { class: cls(c, "emote-p-steam"), fill: "#e5e7eb", opacity: ".95" }, [
          el("circle", { cx: x!, cy: y!, r: 6 }),
          el("circle", { cx: x! + side! * 5.5, cy: y! - 6, r: 5 }),
          el("circle", { cx: x! + side! * 1.5, cy: y! - 11, r: 4 }),
        ]),
      )
    : [];
  const confetti: SvgNode[] = has("confetti")
    ? [...CONFETTI, ...CONFETTI_IN].map(([x, y, fill, turn], i) =>
        el("rect", {
          class: cls(c, "emote-p-confetti"),
          style: `--d:${i * 45}ms`,
          x: x - 2.2,
          y: y - 1.3,
          width: 4.4,
          height: 2.6,
          rx: 0.6,
          fill,
          transform: `rotate(${turn} ${x} ${y})`,
        }),
      )
    : [];
  return [
    grp("defs", {}, [
      grp("clipPath", { id: `${id}t` }, [el("rect", { width: 100, height: 100, rx: 26 })]),
      grp("clipPath", { id: `${id}h` }, [
        el("path", { d: FACES[face.faceShape], transform: e.jaw ? jawStretch(e.jaw) : undefined }),
      ]),
      ...lightDefs(id),
      grp("filter", { id: `${id}s`, x: "-30%", y: "-30%", width: "160%", height: "160%" }, [
        el("feDropShadow", {
          dx: "-0.5",
          dy: "1.5",
          stdDeviation: "1.3",
          "flood-color": mix(c.skin, "#2a120d", 0.75),
          "flood-opacity": ".55",
        }),
      ]),
    ]),
    grp("g", { class: anim ? `emote-m emote-m-${e.motion}` : undefined }, [
      ...tile(c),
      grp("g", { "clip-path": `url(#${id}t)` }, [
        grp("g", { class: e.bust ? cls(c, `emote-p-${e.bust}b`) : undefined }, [
          grp("g", { transform: shift ? `translate(${shift} 0)` : undefined }, main.out),
        ]),
        grp("g", { class: armCls }, arms.out),
        ...over.out,
      ]),
      ...steam,
    ]),
    ...confetti,
  ];
}
