/**
 * How an avatar is drawn: a head and shoulders on a rounded tile, in a 100-unit
 * box, put together from its parts. Pure: it returns the drawing as data
 * (`svgNode.ts`), which `Avatar.tsx` renders and `emoteArt.ts` builds the emotes
 * on.
 *
 * This is a port of the approved "Soft Avatar Sheet" design (December 2026):
 * every shape, color and number is the sheet's, and the functions keep its names
 * (`colors`, `eyes`, `mouth`, `hairFront`, `composeFace`) so the two read side by
 * side. Change a face there first, then here.
 *
 * Hair is fitted to the face: each style's front is the head's own outline,
 * thickened outward by the style's volume (`t`) and cut at the style's hairline.
 * The expressions the emotes put on a face (`EXPRESSION_EYES`, `EXPRESSION_MOUTHS`)
 * are drawn by the same code as the parts, so an emote is the player's own face.
 */
import type { Avatar } from "@hf/shared";
import { Bld, el, grp, n, type SvgAttrs, type SvgNode } from "./svgNode";

export const SKIN_COLORS: Record<Avatar["skin"], string> = {
  porcelain: "#f8dcc8",
  peach: "#f1c29c",
  sand: "#dca473",
  olive: "#c08654",
  umber: "#8c5636",
  cocoa: "#5b3925",
  mint: "#9fe1c3",
  lilac: "#cbb3f2",
};
export const HAIR_COLORS: Record<Avatar["hairColor"], string> = {
  black: "#221c19",
  brown: "#4b301f",
  auburn: "#8c3c1f",
  blonde: "#d8a84f",
  gray: "#9b9ca2",
  pink: "#e2639a",
  blue: "#3d6fd6",
};
export const EYE_COLORS: Record<Avatar["eyeColor"], string> = {
  brown: "#6b4226",
  hazel: "#8a6a2f",
  green: "#3f8a4a",
  blue: "#3c7ad6",
  gray: "#6f7c88",
};
/** Each background's color: also the player card's swatches. */
export const BACKGROUND_COLORS: Record<Avatar["background"], string> = {
  teal: "#3aa58f",
  sky: "#4f97d8",
  violet: "#8a6ad8",
  rose: "#dc5f78",
  amber: "#e5a740",
  lime: "#82b24a",
  slate: "#5d6d82",
  coral: "#e87655",
};
export const OUTFIT_COLORS: Record<Avatar["outfitColor"], string> = {
  forest: "#2f7d5b",
  navy: "#2d4a7c",
  wine: "#8a3046",
  mustard: "#d6a23a",
  charcoal: "#3a3f47",
  cream: "#e9e1cf",
  coral: "#e0694f",
  lavender: "#9b86d6",
};

/** The tile's corner radius, out of 100: a rounded square, not a disc. */
export const TILE_RADIUS = 26;

function hex2(h: string): number[] {
  return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
}
/** `a` mixed `t` of the way towards `b`. */
export function mix(a: string, b: string, t: number): string {
  const x = hex2(a);
  const y = hex2(b);
  return `#${x
    .map((c, i) =>
      Math.round(c + (y[i]! - c) * t)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/** Every color a face is drawn in, worked out once from its parts. */
export interface Paint {
  readonly skin: string;
  /** Skin in shadow: under the chin, inside the ears, the nose. */
  readonly sh: string;
  readonly hair: string;
  readonly outfit: string;
  readonly bg: string;
  readonly eye: string;
  readonly ink: string;
  readonly mouthInk: string;
  readonly brow: string;
  readonly frame: string;
  /** The prefix of this drawing's ids (clips, gradients): ids are page-wide. */
  readonly id: string;
  /** Whether the moving parts carry their animation classes (an emote playing). */
  readonly anim: boolean;
}

export function colors(a: Avatar, id: string, anim = false): Paint {
  const skin = SKIN_COLORS[a.skin];
  const dark = a.skin === "umber" || a.skin === "cocoa";
  const hair = HAIR_COLORS[a.hairColor];
  return {
    skin,
    sh: mix(skin, "#3b1d12", 0.2),
    hair,
    outfit: OUTFIT_COLORS[a.outfitColor],
    bg: BACKGROUND_COLORS[a.background],
    eye: EYE_COLORS[a.eyeColor],
    ink: "#2a1d17",
    mouthInk: dark ? "#2a120d" : mix(skin, "#3a1210", 0.72),
    brow: mix(hair, "#000000", 0.3),
    frame: "#24262b",
    id,
    anim,
  };
}

/** A moving part's classes while an emote plays, and none on a still face. */
export function cls(c: Paint, name: string): string | undefined {
  return c.anim ? `emote-p ${name}` : undefined;
}

export const FACES: Record<Avatar["faceShape"], string> = {
  round:
    "M50 22 C64.5 22 73 32 73 46 C73 60 63.5 70.5 50 70.5 C36.5 70.5 27 60 27 46 C27 32 35.5 22 50 22Z",
  oval: "M50 21 C63 21 71.5 31 71.5 45.5 C71.5 60.5 62 72.5 50 72.5 C38 72.5 28.5 60.5 28.5 45.5 C28.5 31 37 21 50 21Z",
  square:
    "M50 22 C64.5 22 72.5 30.5 72.5 44 C72.5 54 71.5 62 66.5 67 C62.5 70.5 56.5 72 50 72 C43.5 72 37.5 70.5 33.5 67 C28.5 62 27.5 54 27.5 44 C27.5 30.5 35.5 22 50 22Z",
  heart:
    "M50 22 C65 22 73.5 31 73.5 44 C73.5 54.5 67 63.5 58.5 69 C55.5 71 52.8 72 50 72 C47.2 72 44.5 71 41.5 69 C33 63.5 26.5 54.5 26.5 44 C26.5 31 35 22 50 22Z",
};
const BODY = "M6 106 C6 89 20 81.5 37 79.5 Q50 86 63 79.5 C80 81.5 94 89 94 106Z";

type Shape = readonly [tag: string, at: SvgAttrs];

function afroBack(): Shape[] {
  const a: Shape[] = [["circle", { cx: 50, cy: 37, r: 29 }]];
  for (let deg = 0; deg < 360; deg += 30) {
    const r = (deg * Math.PI) / 180;
    a.push(["circle", { cx: 50 + Math.cos(r) * 27, cy: 37 + Math.sin(r) * 26, r: 9 }]);
  }
  return a;
}

/** Half the head's width at the curls' height, per face shape. */
const FACE_HW: Record<Avatar["faceShape"], number> = {
  round: 23,
  oval: 21.5,
  square: 22.5,
  heart: 23.5,
};
const BUZZ_LINE = "M-10 -20 H110 V43 H73 C69 33 61 28.6 50 28.6 C39 28.6 31 33 27 43 H-10Z";
const ROUND_LINE = "M-10 -20 H110 V46 H74 C70 36 62 31 50 31 C38 31 30 36 26 46 H-10Z";
const LONG_BACK = "M21 47 C19 22 34 12 50 12 C66 12 81 22 79 47 L82.5 92 C70 97 30 97 17.5 92Z";

interface HairStyle {
  /** What falls behind the head. */
  readonly back?: readonly Shape[];
  /** How far the hair stands out from the head's outline. */
  readonly t?: number;
  readonly opacity?: number;
  /** The hairline: the front is the head's outline cut to this shape. */
  readonly line?: string;
  readonly curls?: boolean;
  readonly extra?: readonly Shape[];
}

const HAIR: Record<Avatar["hair"], HairStyle> = {
  bald: {},
  buzz: { t: 0.6, opacity: 0.92, line: BUZZ_LINE },
  crop: {
    t: 3.2,
    line: "M-10 -20 H110 V46 H74 C71.5 38 69 34 66 31.5 C58 34 44 33.5 34 30 C30 34 27.5 39 26 46 H-10Z",
  },
  swept: {
    t: 3.8,
    line: "M-10 -20 H110 V46 H75 C71.5 37 66 31.5 58 30 C50 29 41.5 34.5 32.5 33 C29.5 36.5 27 41 25.5 47 H-10Z",
  },
  curly: { t: 3, line: ROUND_LINE, curls: true },
  afro: { back: afroBack(), t: 4.5, line: ROUND_LINE },
  bob: {
    back: [
      [
        "path",
        {
          d: "M21 47 C19 24 33 12.5 50 12.5 C67 12.5 81 24 79 47 L80.5 66 C80.5 70 77 72 73 71 L27 71 C23 72 19.5 70 19.5 66Z",
        },
      ],
    ],
    t: 4,
    line: "M-10 -20 H110 V48 H75 C73.5 41 72 36 69.5 33.5 C60 35 40 35 30.5 33.5 C28 36 26.5 41 25 48 H-10Z",
  },
  long: {
    back: [["path", { d: LONG_BACK }]],
    t: 3.8,
    line: "M-10 -20 H110 V54 H75 C73 39 64.5 29 51.5 25 L50 23 L48.5 25 C35.5 29 27 39 25 54 H-10Z",
  },
  bangs: {
    back: [
      [
        "path",
        {
          d: "M20.5 47 C19 22 34 12 50 12 C66 12 81 22 79.5 47 L81 76 C70 80.5 30 80.5 19 76Z",
        },
      ],
    ],
    t: 4,
    line: "M-10 -20 H110 V62 H75.5 C74.5 49 73 42.5 71 37.6 C60 38.4 40 38.4 29 37.6 C27 42.5 25.5 49 24.5 62 H-10Z",
  },
  sidebangs: {
    back: [["path", { d: LONG_BACK }]],
    t: 3.8,
    line: "M-10 -20 H110 V56 H75.5 C74.5 47 72.5 41.5 69.5 38.6 C60 37.6 47 33.5 38.5 28.8 C33 30.5 27.5 39 25 56 H-10Z",
  },
  bun: {
    back: [["circle", { cx: 50, cy: 13, r: 8.5 }]],
    t: 2.4,
    line: "M-10 -20 H110 V44 H74 C70.5 34 62 29.5 50 29.5 C38 29.5 29.5 34 26 44 H-10Z",
  },
  mohawk: {
    t: 0.6,
    opacity: 0.45,
    line: BUZZ_LINE,
    extra: [
      [
        "path",
        { d: "M44.5 30 C42.5 20 44 10 50 3.5 C56 10 57.5 20 55.5 30 C53 31.5 47 31.5 44.5 30Z" },
      ],
    ],
  },
};

/** The hair over the forehead, in `fill`, clipped by `cid` and moved by `T`. */
function hairFront(
  a: Avatar,
  fill: string,
  cid: string,
  T: string,
  withOpacity: boolean,
): SvgNode[] {
  const H = HAIR[a.hair];
  if (!H.line) return [];
  const kids: SvgNode[] = [
    grp(
      "g",
      {
        "clip-path": `url(#${cid})`,
        opacity: H.opacity && withOpacity ? H.opacity : undefined,
      },
      [
        el("path", {
          d: FACES[a.faceShape],
          fill,
          stroke: fill,
          "stroke-width": H.t! * 2,
          "stroke-linejoin": "round",
        }),
      ],
    ),
  ];
  if (H.curls) {
    const hw = FACE_HW[a.faceShape] + 0.5;
    for (let deg = 192; deg <= 348; deg += 19.5) {
      const r = (deg * Math.PI) / 180;
      kids.push(
        el("circle", { cx: 50 + Math.cos(r) * hw, cy: 43 + Math.sin(r) * 23.5, r: 7.2, fill }),
      );
    }
  }
  for (const [tag, at] of H.extra ?? []) kids.push(el(tag, { ...at, fill }));
  return [
    grp("clipPath", { id: cid }, [el("path", { d: H.line })]),
    grp("g", { transform: T || undefined }, kids),
  ];
}

const HEADWEAR: Record<Avatar["headwear"], readonly Shape[]> = {
  none: [],
  cap: [
    [
      "path",
      { d: "M24.5 39 C24.5 22.5 35.5 12.5 50 12.5 C64.5 12.5 75.5 22.5 75.5 39Z", fill: "#2f6fde" },
    ],
    [
      "path",
      {
        d: "M22 38.5 Q50 32 78 38.5 Q80 44.5 75 44.5 Q50 40 25 44.5 Q20 44.5 22 38.5Z",
        fill: "#2253b0",
      },
    ],
    ["circle", { cx: 50, cy: 13, r: 2.2, fill: "#2253b0" }],
  ],
  beanie: [
    ["path", { d: "M25 40 C25 20 36 9.5 50 9.5 C64 9.5 75 20 75 40Z", fill: "#d94040" }],
    ["rect", { x: 23.5, y: 32, width: 53, height: 11, rx: 5, fill: "#b83232" }],
    ["circle", { cx: 50, cy: 8, r: 6, fill: "#f4c7c0" }],
  ],
  crown: [
    ["path", { d: "M33 26 L31 11 L40.5 18 L50 7 L59.5 18 L69 11 L67 26Z", fill: "#f5c542" }],
    ["rect", { x: 33, y: 22, width: 34, height: 5, rx: 1.5, fill: "#e0a92a" }],
    ["circle", { cx: 50, cy: 18.5, r: 2, fill: "#e5486a" }],
  ],
  bow: [
    [
      "path",
      { d: "M64 20 L55 13.5 Q53.5 20 55 26.5Z M64 20 L73 13.5 Q74.5 20 73 26.5Z", fill: "#ec5c9c" },
    ],
    ["circle", { cx: 64, cy: 20, r: 2.6, fill: "#c93d7d" }],
  ],
  headphones: [
    [
      "path",
      {
        d: "M24 49 C22.5 9.8 77.5 9.8 76 49",
        fill: "none",
        stroke: "#2b2f36",
        "stroke-width": 5,
        "stroke-linecap": "round",
      },
    ],
    [
      "path",
      {
        d: "M37.5 23 Q50 16.6 62.5 23",
        fill: "none",
        stroke: "#4a515c",
        "stroke-width": 1.6,
        "stroke-linecap": "round",
      },
    ],
    ["rect", { x: 19, y: 41, width: 10, height: 17, rx: 4.5, fill: "#3a404a" }],
    ["rect", { x: 71, y: 41, width: 10, height: 17, rx: 4.5, fill: "#3a404a" }],
  ],
};

const LINE = { fill: "none", "stroke-linecap": "round", "stroke-linejoin": "round" } as const;

/** The two eyes' centers, and which side each is on (-1 the viewer's left). */
type EyeAt = readonly [cx: number, cy: number, side: number];
const EYES_AT: readonly EyeAt[] = [
  [40, 48.5, -1],
  [60, 48.5, 1],
];

/** The drawing helpers an expression's eyes may use. */
interface EyeKit {
  readonly b: Bld;
  readonly c: Paint;
  readonly open: (cx: number, cy: number, side: number) => void;
  readonly P: readonly EyeAt[];
}

/** Eyes an emote puts on a face, beyond the ones a player can choose. */
export const EXPRESSION_EYES = {
  squeezed(o: EyeKit) {
    o.b.add("path", {
      d: "M35.5 45.5 L42.5 49 L35.5 52.5 M64.5 45.5 L57.5 49 L64.5 52.5",
      stroke: o.c.ink,
      "stroke-width": 2.3,
      ...LINE,
    });
  },
  sobbing(o: EyeKit) {
    o.b.add("path", {
      d: "M35.5 48 Q40 51.8 44.5 48 M55.5 48 Q60 51.8 64.5 48",
      stroke: o.c.ink,
      "stroke-width": 2.2,
      ...LINE,
    });
  },
  glare(o: EyeKit) {
    for (const p of o.P) {
      o.open(p[0], p[1], p[2]);
      const lid =
        p[2] < 0
          ? "M-6.2 -4.4 L6.2 0.3 L6.2 -8 L-6.2 -8Z"
          : "M-6.2 0.3 L6.2 -4.4 L6.2 -8 L-6.2 -8Z";
      const line = p[2] < 0 ? "M-5.6 -4.2 L5.8 0.1" : "M-5.8 0.1 L5.6 -4.2";
      o.b.push(
        grp("g", { transform: `translate(${p[0]} ${p[1]})` }, [
          el("path", { d: lid, fill: o.c.skin }),
          el("path", { d: line, stroke: o.c.ink, "stroke-width": 1.8, ...LINE }),
        ]),
      );
    }
  },
  wide(o: EyeKit) {
    for (const p of o.P) {
      o.b.push(
        grp("g", { transform: `translate(${p[0]} ${p[1]})` }, [
          el("ellipse", { cx: 0, cy: 0, rx: 5.6, ry: 6.4, fill: "#fff" }),
          el("circle", { cx: 0, cy: 0.4, r: 2.6, fill: o.c.eye }),
          el("circle", { cx: 0, cy: 0.4, r: 1.3, fill: "#1b1410" }),
          el("circle", { cx: 1, cy: -1, r: 0.9, fill: "#fff" }),
          el("path", {
            d: "M-6.2 -0.8 Q0 -12.2 6.2 -0.8",
            stroke: o.c.ink,
            "stroke-width": 1.6,
            ...LINE,
          }),
        ]),
      );
    }
  },
  /** Bored: heavy flat lids, the eyes drifting up under them. */
  bored(o: EyeKit) {
    for (const p of o.P) {
      o.b.push(
        grp("g", { transform: `translate(${p[0]} ${p[1]})` }, [
          el("ellipse", { cx: 0, cy: 0, rx: 4.8, ry: 5.4, fill: "#fff" }),
          el("circle", { cx: 0.5, cy: 0.5, r: 3.1, fill: o.c.eye }),
          el("circle", { cx: 0.5, cy: 0.3, r: 1.6, fill: "#1b1410" }),
          el("circle", { cx: 1.6, cy: 0.9, r: 0.8, fill: "#fff" }),
          el("path", { d: "M-6 -1.3 Q0 -2.3 6 -1.3 L6 -7.2 L-6 -7.2Z", fill: o.c.skin }),
          el("path", {
            d: "M-5.6 -1.2 Q0 -2.2 5.6 -1.2",
            stroke: o.c.ink,
            "stroke-width": 1.8,
            ...LINE,
          }),
          el("path", { d: "M-4.2 5.6 Q0 7 4.2 5.6", stroke: o.c.sh, "stroke-width": 1, ...LINE }),
        ]),
      );
    }
  },
  /** Rolled up and to the side (the shrug); the irises roll there when animated. */
  rollside(o: EyeKit) {
    for (const p of o.P) {
      o.b.push(
        grp("g", { transform: `translate(${p[0]} ${p[1]})` }, [
          el("ellipse", { cx: 0, cy: 0, rx: 5.4, ry: 6, fill: "#fff" }),
          grp("g", { class: cls(o.c, "emote-p-eyeroll") }, [
            el("circle", { cx: 1.7, cy: -2.5, r: 3, fill: o.c.eye }),
            el("circle", { cx: 1.9, cy: -2.8, r: 1.6, fill: "#1b1410" }),
            el("circle", { cx: 2.9, cy: -3.8, r: 0.8, fill: "#fff" }),
          ]),
          el("path", {
            d: "M-6 -0.8 Q0 -11.6 6 -0.8",
            stroke: o.c.ink,
            "stroke-width": 1.6,
            ...LINE,
          }),
        ]),
      );
    }
  },
  /** Furious (the yell): wide and round, small pupils, each cut by a lid slanting down hard to the nose. */
  fury(o: EyeKit) {
    for (const p of o.P) {
      const s = p[2] < 0 ? 1 : -1;
      o.b.push(
        grp("g", { transform: `translate(${p[0]} ${p[1]}) scale(${s} 1)` }, [
          el("circle", {
            cx: 0,
            cy: 0,
            r: 6.5,
            fill: "#fff",
            stroke: o.c.ink,
            "stroke-width": 1.4,
          }),
          el("circle", { cx: 0.6, cy: 1.2, r: 2.5, fill: o.c.eye }),
          el("circle", { cx: 0.6, cy: 1.2, r: 1.45, fill: "#1b1410" }),
          el("circle", { cx: 1.4, cy: 0.4, r: 0.7, fill: "#fff" }),
          el("path", { d: "M-8 -6.4 L8 -0.6 L8 -8.6 L-8 -8.6Z", fill: o.c.skin }),
          el("path", { d: "M-6.6 -5.6 L6.9 -0.8", stroke: o.c.ink, "stroke-width": 1.9, ...LINE }),
        ]),
      );
    }
  },
} as const;

export type ExpressionEyes = keyof typeof EXPRESSION_EYES;
export type EyesDrawn = Avatar["eyes"] | ExpressionEyes;

function eyes(b: Bld, variant: EyesDrawn, c: Paint): void {
  const P = EYES_AT;
  function open(cx: number, cy: number, side: number, big = false, lashes = false) {
    const s = big ? 1.2 : 1;
    const kids = [
      el("ellipse", { cx: 0, cy: 0, rx: 4.8, ry: 5.4, fill: "#fff" }),
      el("circle", { cx: 0, cy: 0.6, r: 3.4, fill: c.eye }),
      el("circle", { cx: 0, cy: 0.6, r: 1.75, fill: "#1b1410" }),
      el("circle", { cx: 1.2, cy: -1.1, r: 1.15, fill: "#fff" }),
      el("path", {
        d: "M-5.4 -0.6 Q0 -10.4 5.4 -0.6",
        stroke: c.ink,
        "stroke-width": 1.6,
        fill: "none",
        "stroke-linecap": "round",
      }),
    ];
    if (lashes) {
      kids.push(
        el("path", {
          d: `M${side * 4.6} -3.2 l${side * 2.3} -1.6 M${side * 2.6} -4.9 l${side * 1.2} -2.1`,
          stroke: c.ink,
          "stroke-width": 1.3,
          "stroke-linecap": "round",
        }),
      );
    }
    b.push(grp("g", { transform: `translate(${cx} ${cy}) scale(${s})` }, kids));
  }
  function closed(cx: number, cy: number) {
    b.add("path", {
      d: `M${cx - 4.4} ${cy + 1.4} Q${cx} ${cy - 4} ${cx + 4.4} ${cy + 1.4}`,
      stroke: c.ink,
      "stroke-width": 2,
      fill: "none",
      "stroke-linecap": "round",
    });
  }
  function sleepy(cx: number, cy: number) {
    open(cx, cy, 1, false, false);
    b.push(
      grp("g", { transform: `translate(${cx} ${cy})` }, [
        el("path", { d: "M-5.9 0.6 Q0 -2.2 5.9 0.6 L5.9 -7 L-5.9 -7Z", fill: c.skin }),
        el("path", {
          d: "M-5.4 0.6 Q0 -2 5.4 0.6",
          stroke: c.ink,
          "stroke-width": 1.6,
          fill: "none",
          "stroke-linecap": "round",
        }),
      ]),
    );
  }
  function star(cx: number, cy: number) {
    let d = "";
    for (let k = 0; k < 10; k++) {
      const r = k % 2 ? 2.5 : 5.6;
      const t = -Math.PI / 2 + (k * Math.PI) / 5;
      d += `${k ? " L" : "M"}${n(cx + Math.cos(t) * r)} ${n(cy + 0.4 + Math.sin(t) * r)}`;
    }
    b.add("path", {
      d: `${d}Z`,
      fill: "#ffc83d",
      stroke: "#e8960f",
      "stroke-width": 1.5,
      "stroke-linejoin": "round",
    });
    b.add("circle", { cx: cx - 1.2, cy: cy - 1, r: 0.9, fill: "#fff", opacity: 0.9 });
  }
  function roll(cx: number, cy: number) {
    b.push(
      grp("g", { transform: `translate(${cx} ${cy})` }, [
        el("ellipse", { cx: 0, cy: 0, rx: 4.8, ry: 5.4, fill: "#fff" }),
        el("circle", { cx: 0, cy: -2.5, r: 2.9, fill: c.eye }),
        el("circle", { cx: 0, cy: -3.1, r: 1.5, fill: "#1b1410" }),
        el("path", {
          d: "M-5.4 -0.6 Q0 -10.4 5.4 -0.6",
          stroke: c.ink,
          "stroke-width": 1.6,
          fill: "none",
          "stroke-linecap": "round",
        }),
      ]),
    );
  }
  function heart(cx: number, cy: number) {
    b.push(
      grp("g", { transform: `translate(${cx} ${cy + 0.3}) scale(1.12)` }, [
        el("path", {
          d: HEART,
          fill: "#f0466b",
          stroke: "#c41d48",
          "stroke-width": 0.7,
          "stroke-linejoin": "round",
        }),
        el("ellipse", {
          cx: -2.4,
          cy: -2.6,
          rx: 1.1,
          ry: 0.7,
          fill: "#fff",
          opacity: 0.85,
          transform: "rotate(-35 -2.4 -2.6)",
        }),
      ]),
    );
  }
  function spiral(cx: number, cy: number) {
    // Like Apple's dizzy face: one even spiral from the middle out, the same way
    // in both eyes, ending at the top.
    let d = "";
    const turns = 2.4;
    const steps = 120;
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      const r = 6 * t;
      const a2 = -Math.PI / 2 + (t - 1) * turns * 2 * Math.PI;
      d += `${k ? " L" : "M"}${n(cx + Math.cos(a2) * r)} ${n(cy + Math.sin(a2) * r)}`;
    }
    // No white behind it, so on the darkest skins it is drawn light to stay visible.
    const dark = c.skin === SKIN_COLORS.umber || c.skin === SKIN_COLORS.cocoa;
    b.add("path", {
      d,
      stroke: dark ? "#f3e6da" : c.ink,
      "stroke-width": 1.55,
      fill: "none",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    });
  }
  function googly(cx: number, cy: number, i: number) {
    const off = i === 0 ? [1.7, 2.1] : [-2.1, -1.3];
    b.add("circle", { cx, cy, r: 6, fill: "#fff", stroke: c.ink, "stroke-width": 1.1 });
    b.add("circle", { cx: cx + off[0]!, cy: cy + off[1]!, r: 2.9, fill: "#1b1410" });
    b.add("circle", { cx: cx + off[0]! + 0.9, cy: cy + off[1]! - 0.9, r: 0.8, fill: "#fff" });
  }
  if (variant in EXPRESSION_EYES) {
    EXPRESSION_EYES[variant as ExpressionEyes]({ b, c, open, P });
    return;
  }
  P.forEach(([cx, cy, side], i) => {
    switch (variant as Avatar["eyes"]) {
      case "open":
        return open(cx, cy, side);
      case "big":
        return open(cx, cy, side, true);
      case "sleepy":
        return sleepy(cx, cy);
      case "wink":
        return i === 0 ? open(cx, cy, side) : closed(cx, cy);
      case "happy":
        return closed(cx, cy);
      case "lashes":
        return open(cx, cy, side, false, true);
      case "stars":
        return star(cx, cy);
      case "hearts":
        return heart(cx, cy);
      case "roll":
        return roll(cx, cy);
      case "spiral":
        return spiral(cx, cy);
      case "googly":
        return googly(cx, cy, i);
    }
  });
}

/** A heart, about its middle: the hearts eyes, and the one a kiss blows. */
export const HEART =
  "M0 4.2 C-6 0.4 -6.2 -3.6 -3.2 -4.7 C-1.5 -5.3 -0.4 -4.3 0 -3 C0.4 -4.3 1.5 -5.3 3.2 -4.7 C6.2 -3.6 6 0.4 0 4.2Z";
/** The inside of a mouth, and its tongue. */
export const MOUTH_INSIDE = "#6a2321";
export const TONGUE = "#ef7d8d";

/** Mouths an emote puts on a face, beyond the ones a player can choose. */
export const EXPRESSION_MOUTHS = {
  /**
   * The yell of rage: a shout pulled down at the corners, narrow under the nose
   * and wide at the jaw, both rows of teeth bared.
   */
  rage(b: Bld, c: Paint) {
    const tooth = { stroke: "#cfc9c0", "stroke-width": 0.7, fill: "none" };
    const OUTL =
      "M43.6 59.8 Q50 57.6 56.4 59.8 Q58.6 60.6 59.4 63 L61.9 70.6 Q63 74.4 59.4 74 Q50 71.6 40.6 74 Q37 74.4 38.1 70.6 L40.6 63 Q41.4 60.6 43.6 59.8Z";
    b.push(grp("clipPath", { id: `${c.id}m` }, [el("path", { d: OUTL })]));
    b.add("path", { d: OUTL, fill: MOUTH_INSIDE });
    b.push(
      grp("g", { "clip-path": `url(#${c.id}m)` }, [
        el("path", { d: "M41 66.4 Q50 62.6 59 66.4 L61 72 Q50 69 39 72Z", fill: "#3f1113" }),
        el("path", { d: "M50 63.6 Q51.4 66.2 50 67.6 Q48.6 66.2 50 63.6Z", fill: "#e0607a" }),
        el("path", {
          d: "M42.4 71.6 Q44.4 67.2 50 67.4 Q55.6 67.2 57.6 71.6 Q50 70 42.4 71.6Z",
          fill: TONGUE,
        }),
        el("path", { d: "M38 57 H62 L60.4 63.9 Q50 61.2 39.6 63.9Z", fill: "#fff" }),
        el("path", { d: "M45.2 58 V62.6 M50 58 V62 M54.8 58 V62.6", ...tooth }),
        el("path", { d: "M36.4 71.6 Q50 67.6 63.600 71.6 L64 76 H36Z", fill: "#fff" }),
        el("path", { d: "M44.6 69.8 V74 M50 69.2 V73 M55.4 69.8 V74", ...tooth }),
      ]),
    );
    b.add("path", {
      d: OUTL,
      fill: "none",
      stroke: c.mouthInk,
      "stroke-width": 1.3,
      "stroke-linejoin": "round",
    });
  },
  /** The shrug's "uhh": hanging open, corners down, the tongue lying in it. */
  uhh(b: Bld, c: Paint) {
    b.push(
      grp("g", { transform: "translate(0 -1.6)" }, [
        el("path", {
          d: "M44.4 62 Q50 59.6 55.6 62 Q58.8 65.4 58.2 69.6 Q50 66.6 41.8 69.6 Q41.2 65.4 44.4 62Z",
          fill: MOUTH_INSIDE,
          stroke: c.mouthInk,
          "stroke-width": 1.1,
          "stroke-linejoin": "round",
        }),
        el("path", {
          d: "M46.8 68 Q48.4 64.4 52.4 64.6 Q56.4 64.9 57.2 68.9 Q51.4 67 46.8 68Z",
          fill: TONGUE,
        }),
      ]),
    );
  },
  /** Bored, and pushed aside by the finger: a short flat line, its end turned down. */
  bored(b: Bld, c: Paint) {
    b.add("path", {
      d: "M42.8 65.4 Q46 64 49.6 64.8",
      stroke: c.mouthInk,
      "stroke-width": 1.9,
      fill: "none",
      "stroke-linecap": "round",
    });
  },
  pucker(b: Bld, c: Paint) {
    b.add("path", {
      d: "M48.6 61.4 Q53 61.6 51.2 64 Q53.4 66 48.8 67",
      stroke: c.mouthInk,
      "stroke-width": 1.9,
      fill: "none",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    });
  },
  /** Two rows of teeth, the bottom row chattering against the top. */
  chatter(b: Bld, c: Paint) {
    const row = (y: number) => [
      el("rect", { x: 41, y, width: 18, height: 3.6, rx: 1.2, fill: "#fff" }),
      el("path", {
        d: `M45.5 ${y} v3.6 M50 ${y} v3.6 M54.5 ${y} v3.6`,
        stroke: "#d5d0c8",
        "stroke-width": 0.7,
      }),
    ];
    b.add("path", {
      d: "M39.6 60.4 Q50 58.4 60.4 60.4 Q62.2 64.8 60.4 69.2 Q50 71.2 39.6 69.2 Q37.8 64.8 39.6 60.4Z",
      fill: MOUTH_INSIDE,
      stroke: c.mouthInk,
      "stroke-width": 1.1,
      "stroke-linejoin": "round",
    });
    b.push(...row(60.9));
    b.push(grp("g", { class: cls(c, "emote-p-chatter") }, row(65.2)));
  },
  laugh(b: Bld, c: Paint) {
    b.add("path", {
      d: "M41 60 H59 Q58.5 72.5 50 72.5 Q41.5 72.5 41 60Z",
      fill: MOUTH_INSIDE,
      stroke: c.mouthInk,
      "stroke-width": 1.1,
      "stroke-linejoin": "round",
    });
    b.add("path", { d: "M41.8 60.6 H58.2 L57.8 63.3 H42.2Z", fill: "#fff" });
    b.add("ellipse", { cx: 50, cy: 69.6, rx: 4.6, ry: 2.3, fill: TONGUE });
  },
  wail(b: Bld, c: Paint) {
    b.add("path", {
      d: "M42.5 70.5 Q43.5 60.5 50 60.5 Q56.5 60.5 57.5 70.5 Q50 67.2 42.5 70.5Z",
      fill: MOUTH_INSIDE,
      stroke: c.mouthInk,
      "stroke-width": 1.1,
      "stroke-linejoin": "round",
    });
  },
  snarl(b: Bld, c: Paint) {
    b.add("rect", {
      x: 41.5,
      y: 60.5,
      width: 17,
      height: 7.4,
      rx: 2.6,
      fill: "#fff",
      stroke: c.mouthInk,
      "stroke-width": 1.1,
    });
    b.add("path", {
      d: "M41.5 64.2 H58.5 M47 60.5 V67.9 M53 60.5 V67.9",
      stroke: c.mouthInk,
      "stroke-width": 0.9,
      fill: "none",
    });
  },
  /** The jaw drops open: it grows down from its top as the emote starts. */
  gape(b: Bld, c: Paint) {
    b.push(
      grp("g", { class: cls(c, "emote-p-jaw") }, [
        el("ellipse", {
          cx: 50,
          cy: 65.5,
          rx: 4.3,
          ry: 6.2,
          fill: MOUTH_INSIDE,
          stroke: c.mouthInk,
          "stroke-width": 1.1,
        }),
        el("ellipse", { cx: 50, cy: 69.4, rx: 2.7, ry: 1.5, fill: TONGUE }),
      ]),
    );
  },
} as const;

export type ExpressionMouth = keyof typeof EXPRESSION_MOUTHS;
export type MouthDrawn = Avatar["mouth"] | ExpressionMouth;

function mouth(b: Bld, m: MouthDrawn, c: Paint): void {
  const L = {
    stroke: c.mouthInk,
    "stroke-width": 1.9,
    fill: "none",
    "stroke-linecap": "round",
  } as const;
  if (m in EXPRESSION_MOUTHS) {
    EXPRESSION_MOUTHS[m as ExpressionMouth](b, c);
    return;
  }
  switch (m as Avatar["mouth"]) {
    case "smile":
      b.add("path", { d: "M43.5 62 Q50 68 56.5 62", ...L });
      break;
    case "grin":
      b.add("path", {
        d: "M42.5 61 H57.5 Q57 69.5 50 69.5 Q43 69.5 42.5 61Z",
        fill: MOUTH_INSIDE,
        stroke: c.mouthInk,
        "stroke-width": 1.1,
        "stroke-linejoin": "round",
      });
      b.add("path", { d: "M43.4 61.6 H56.6 L56.2 64 H43.8Z", fill: "#fff" });
      break;
    case "flat":
      b.add("path", { d: "M45.5 64 H54.5", ...L });
      break;
    case "open":
      b.add("ellipse", {
        cx: 50,
        cy: 64.5,
        rx: 3.2,
        ry: 3.4,
        fill: MOUTH_INSIDE,
        stroke: c.mouthInk,
        "stroke-width": 1.1,
      });
      b.add("ellipse", { cx: 50, cy: 66.6, rx: 2, ry: 1.1, fill: TONGUE });
      break;
    case "tongue":
      b.add("path", {
        d: "M45.2 63.6 Q45 72.4 50 72.6 Q55 72.4 54.8 63.6 Q50 66.2 45.2 63.6Z",
        fill: TONGUE,
        stroke: "#c94f63",
        "stroke-width": 0.8,
        "stroke-linejoin": "round",
      });
      b.add("path", {
        d: "M50 65.6 V69.6",
        stroke: "#c94f63",
        "stroke-width": 0.9,
        "stroke-linecap": "round",
      });
      b.add("path", { d: "M42.5 61.6 Q50 67.8 57.5 61.6", ...L });
      break;
    case "smirk":
      b.add("path", { d: "M44.5 64.5 Q51 66.5 56.5 61.2", ...L });
      break;
  }
}

type BrowShape = Exclude<Avatar["brows"], "none">;
const BROWS: Record<BrowShape, { d: string; w: number; fill?: boolean }> = {
  soft: { d: "M34 41 Q40 37.4 46 39.8", w: 2.3 },
  straight: { d: "M34 40.2 H46", w: 2.7 },
  arched: { d: "M34.5 42.8 Q38 34 46 38.6", w: 2.1 },
  angled: { d: "M34 41.8 L41.2 37.4 L46 39.4", w: 2.3 },
  thin: { d: "M35 40.6 Q40 38.6 45 39.8", w: 1.1 },
  thick: { d: "M33.6 42 Q39 35 46.6 37.8 L46.3 41.6 Q39.6 39.6 34.2 43.6Z", w: 1, fill: true },
  // One brow across: each half meets the other at the middle, so it mirrors like the rest.
  unibrow: { d: "M33.8 41.4 Q39.5 36.8 45.5 39.2 Q48 40.2 50.5 40.2", w: 2.9 },
};

/**
 * An expression over a face (an emote): its eyes and mouth instead of the
 * player's, its brows, and what it draws on the face and over it.
 */
export interface Expression {
  readonly eyes: EyesDrawn;
  readonly mouth: MouthDrawn;
  /** Whether it needs brows even on a face without them. */
  readonly brows: boolean;
  /** How far the jaw drops (the yell), stretching the head's outline downward. */
  readonly jaw: number;
  /** The expression draws its own nose. */
  readonly noNose: boolean;
  readonly browRot: number;
  /** A brow shape of its own (anger reads only with straight brows). */
  readonly browShape?: BrowShape;
  readonly browLift: number;
  /** Drawn on the skin, under the nose and mouth (blush, a flush, tears). */
  readonly onFace?: (b: Bld, c: Paint, id: string) => void;
  /** Drawn over everything on the head (sunglasses, a hat, a horn). */
  readonly overFace?: (b: Bld, c: Paint) => void;
}

/** The scale that drops the jaw by `jaw` units, stretching the head from its top. */
export function jawStretch(jaw: number): string {
  return `translate(0 22) scale(1 ${n(1 + jaw / 49)}) translate(0 -22)`;
}

/** The whole bust: hair behind, shoulders, neck, then the head and all on it. */
export function composeFace(b: Bld, a: Avatar, ex: Expression | null, id: string, c: Paint): void {
  const H = HAIR[a.hair];
  const hw = HEADWEAR[a.headwear];
  b.push(
    grp(
      "g",
      {},
      (H.back ?? []).map(([tag, at]) => el(tag, { ...at, fill: c.hair })),
    ),
  );
  b.add("path", { d: BODY, fill: c.outfit });
  b.add("path", { d: BODY, fill: `url(#${id}l)` });
  if (a.outfit === "hoodie") {
    b.add("path", {
      d: "M27 84 C32 75 41 72.5 50 72.5 C59 72.5 68 75 73 84 C66 80.5 58 79.5 50 79.5 C42 79.5 34 80.5 27 84Z",
      fill: mix(c.outfit, "#000000", 0.25),
    });
  }
  b.add("rect", { x: 42, y: 58, width: 16, height: 27, rx: 3, fill: c.skin });
  b.add("path", { d: "M42 63 H58 V73 Q50 78.5 42 73Z", fill: c.sh });
  const dk = mix(c.outfit, "#000000", 0.28);
  const neckline = { stroke: dk, fill: "none", "stroke-linecap": "round" } as const;
  if (a.outfit === "tee")
    b.add("path", { d: "M40.5 80 Q50 89.5 59.5 80", ...neckline, "stroke-width": 2.4 });
  if (a.outfit === "sweater")
    b.add("path", { d: "M39 79.5 Q50 93 61 79.5", ...neckline, "stroke-width": 4.5 });
  if (a.outfit === "hoodie") {
    b.add("path", { d: "M40 80 Q50 90 60 80", ...neckline, "stroke-width": 2.4 });
    b.add("path", {
      d: "M45 86 v10 M55 86 v10",
      stroke: "#f1ece2",
      "stroke-width": 1.4,
      "stroke-linecap": "round",
    });
  }
  if (a.outfit === "collar") {
    b.add("path", { d: "M50 87 V106", stroke: dk, "stroke-width": 1.4 });
    b.add("path", {
      d: "M41 79 L49.5 88 L43.5 92.5 L36.5 82Z M59 79 L50.5 88 L56.5 92.5 L63.5 82Z",
      fill: "#f3efe6",
      stroke: "none",
      "stroke-width": 1.4,
      "stroke-linejoin": "round",
    });
  }

  const head = new Bld();
  for (const x of [27.6, 72.4]) {
    head.add("ellipse", { cx: x, cy: 49.5, rx: 4.2, ry: 6, fill: c.skin });
    head.add("ellipse", { cx: x, cy: 49.5, rx: 2, ry: 3.4, fill: c.sh });
  }
  const face = FACES[a.faceShape];
  // A dropped jaw (the yell): the head's outline is stretched downward from its
  // top, and the hair and beard that follow that outline stretch with it.
  const jaw = ex?.jaw ?? 0;
  const jawT = jaw ? jawStretch(jaw) : undefined;
  const beardT = jaw ? `translate(0 49) scale(1 ${n(1 + jaw / 27)}) translate(0 -49)` : undefined;
  head.add("path", { d: face, fill: c.skin, transform: jawT });
  head.add("path", { d: face, fill: `url(#${id}f)`, transform: jawT });
  // The shadow the hair and a hat cast on the forehead.
  const hwShade = hw.filter(([, at]) => at.fill !== "none");
  if (H.line || hwShade.length) {
    head.push(
      grp("g", { "clip-path": `url(#${id}h)`, opacity: 0.45 }, [
        ...hairFront(a, c.sh, `${id}hs`, `translate(0 2.8)${jawT ? ` ${jawT}` : ""}`, false),
        ...hwShade.map(([tag, at]) =>
          el(tag, { ...at, fill: c.sh, opacity: undefined, transform: "translate(0 2.8)" }),
        ),
      ]),
    );
  }
  for (const x of [35.5, 64.5]) {
    head.add("ellipse", { cx: x, cy: 57.8, rx: 4.6, ry: 2.7, fill: "#ff6b6b", opacity: 0.2 });
  }
  ex?.onFace?.(head, c, id);

  if (ex?.noNose) {
    // The expression draws its own nose.
  } else if (a.nose === "button") {
    head.add("ellipse", { cx: 50, cy: 56.6, rx: 2.6, ry: 1.7, fill: c.sh });
  } else if (a.nose === "line") {
    head.add("path", {
      d: "M50.6 51 Q47.4 56 49.4 57.8 Q51 58.5 52.5 57.6",
      stroke: c.sh,
      "stroke-width": 1.8,
      fill: "none",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    });
  }

  const fh = a.facialHair;
  // Stubble and a goatee are cut to the face's own outline, so they follow every
  // jaw and chin instead of spilling past a narrower one.
  const onFace = (node: SvgNode) => grp("g", { "clip-path": `url(#${id}h)` }, [node]);
  if (fh === "stubble") {
    head.push(
      onFace(
        el("path", {
          d: "M26 52 C27 68 38 76 50 76 C62 76 73 68 74 52 C68 60.5 59 59.6 50 59.6 C41 59.6 32 60.5 26 52Z",
          fill: c.hair,
          opacity: 0.28,
          transform: beardT,
        }),
      ),
    );
  }
  if (fh === "beard") {
    head.add("path", {
      d: "M27.5 49 C27.5 66 38 76 50 76 C62 76 72.5 66 72.5 49 C70.5 57 65 60 60.5 60 C56.5 58.6 53 58.3 50 58.3 C47 58.3 43.5 58.6 39.5 60 C35 60 29.5 57 27.5 49Z",
      fill: c.hair,
      transform: beardT,
    });
  }
  if (fh === "moustache" || fh === "beard") {
    head.add("path", {
      d: "M41.5 61 Q45.5 56.8 50 59 Q54.5 56.8 58.5 61 Q54.5 62.3 50 61 Q45.5 62.3 41.5 61Z",
      fill: fh === "beard" ? mix(c.hair, "#000000", 0.15) : c.hair,
    });
  }
  if (fh === "goatee") {
    head.push(
      onFace(
        el("path", {
          d: "M50 66.4 C53 66.4 54.6 68.6 54.2 70.9 C53.8 73.3 51.8 75 50 75.4 C48.2 75 46.2 73.3 45.8 70.9 C45.4 68.6 47 66.4 50 66.4Z",
          fill: c.hair,
          transform: jaw ? `translate(0 ${jaw})` : undefined,
        }),
      ),
    );
  }

  // A moustache sits where the top lip was, so the mouth moves down under it.
  const lips = new Bld();
  mouth(lips, ex ? ex.mouth : a.mouth, c);
  head.push(
    grp(
      "g",
      { transform: fh === "moustache" || fh === "beard" ? "translate(0 1.2)" : undefined },
      lips.out,
    ),
  );

  // Shades hide the eyes entirely.
  if (a.glasses !== "shades") eyes(head, ex ? ex.eyes : a.eyes, c);

  const browKind: Avatar["brows"] =
    ex?.browShape ?? (a.brows === "none" && ex?.brows ? "soft" : a.brows);
  if (browKind !== "none") {
    const { d, w, fill } = BROWS[browKind];
    const bf = fill ? c.brow : "none";
    const lift = ex ? ex.browLift : 0;
    const rot = ex?.browRot ? ` rotate(${ex.browRot} 40 39.5)` : "";
    const brow = {
      d,
      stroke: c.brow,
      "stroke-width": w,
      fill: bf,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    };
    head.push(
      grp("g", { transform: `translate(0 ${lift})` }, [
        el("path", { ...brow, transform: rot || undefined }),
        el("path", { ...brow, transform: `matrix(-1 0 0 1 100 0)${rot}` }),
      ]),
    );
  }

  if (a.glasses !== "none") {
    const fr = {
      stroke: c.frame,
      "stroke-width": 1.9,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    };
    if (a.glasses === "round") {
      for (const x of [40, 60]) {
        head.add("circle", { cx: x, cy: 48.5, r: 6.6, fill: "rgba(255,255,255,0.14)", ...fr });
      }
    }
    if (a.glasses === "square") {
      for (const x of [33, 53]) {
        head.add("rect", {
          x,
          y: 43,
          width: 14,
          height: 11,
          rx: 3.5,
          fill: "rgba(255,255,255,0.14)",
          ...fr,
        });
      }
    }
    if (a.glasses === "shades") {
      for (const x of [32.5, 52.5]) {
        head.add("rect", { x, y: 43, width: 15, height: 10.5, rx: 4, fill: "#15171c", ...fr });
      }
      head.add("path", {
        d: "M35.6 45.8 h3.6 M55.6 45.8 h3.6",
        stroke: "#fff",
        "stroke-width": 1,
        opacity: 0.6,
        "stroke-linecap": "round",
      });
    }
    head.add("path", {
      d: "M46.6 47.5 Q50 45.5 53.4 47.5 M33.4 47 L27.5 46 M66.6 47 L72.5 46",
      fill: "none",
      ...fr,
    });
  }

  head.push(...hairFront(a, c.hair, `${id}hf`, jawT ?? "", true));
  for (const [tag, at] of hw) head.add(tag, at);
  ex?.overFace?.(head, c);
  b.push(grp("g", {}, head.out));
}

/** The gradients every face is lit by: the shirt and tile (`l`) and the face (`f`). */
export function lightDefs(id: string): SvgNode[] {
  return [
    grp("linearGradient", { id: `${id}l`, x1: 0, y1: 0, x2: 0, y2: 1 }, [
      el("stop", { offset: "0", "stop-color": "#fff", "stop-opacity": ".22" }),
      el("stop", { offset: ".55", "stop-color": "#fff", "stop-opacity": "0" }),
      el("stop", { offset: "1", "stop-color": "#000", "stop-opacity": ".14" }),
    ]),
    grp("radialGradient", { id: `${id}f`, cx: ".36", cy: ".3", r: ".8" }, [
      el("stop", { offset: "0", "stop-color": "#fff", "stop-opacity": ".28" }),
      el("stop", { offset: ".55", "stop-color": "#fff", "stop-opacity": "0" }),
      el("stop", { offset: "1", "stop-color": "#000", "stop-opacity": ".1" }),
    ]),
  ];
}

/** The colored tile with its light. */
export function tile(c: Paint): SvgNode[] {
  const r = { width: 100, height: 100, rx: TILE_RADIUS };
  return [el("rect", { ...r, fill: c.bg }), el("rect", { ...r, fill: `url(#${c.id}l)` })];
}

/**
 * An avatar's whole picture, the children of an `<svg viewBox="0 0 100 100">`.
 * `id` prefixes its clip and gradient ids, which must be unique on the page.
 */
export function avatarArt(a: Avatar, id: string): SvgNode[] {
  const c = colors(a, id);
  const main = new Bld();
  composeFace(main, a, null, id, c);
  return [
    grp("defs", {}, [
      grp("clipPath", { id: `${id}t` }, [el("rect", { width: 100, height: 100, rx: TILE_RADIUS })]),
      grp("clipPath", { id: `${id}h` }, [el("path", { d: FACES[a.faceShape] })]),
      ...lightDefs(id),
    ]),
    ...tile(c),
    grp("g", { "clip-path": `url(#${id}t)` }, main.out),
  ];
}
