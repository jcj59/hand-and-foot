/**
 * The emotes: big animated expressions of the sender's own face, as Clash Royale
 * draws its emotes. Each is the player's avatar (their skin, hair, hat,
 * background, glasses and facial hair) with the expression drawn over it: eyes,
 * mouth, brows, and extras such as tears, hands, sunglasses or confetti, moved by
 * one motion for the whole face.
 *
 * This module is the model only, pure and tested: what each emote is, from the
 * approved "Soft Avatar Sheet" (December 2026). `emoteArt.ts` draws it.
 */
import { PICKER_EMOTES } from "@hf/shared";
import type { ExpressionEyes, ExpressionMouth } from "../profile/avatarArt";
import type { Avatar } from "@hf/shared";

/** An emote's id: one of the picker's emotes, which reuse the old emoji ids. */
export type EmoteId = (typeof PICKER_EMOTES)[number];

/** What is drawn on, around or over the face. */
export type EmoteExtra =
  | "joy-tears" // big drops bursting from the outer eye corners
  | "tear-streams" // tears running down both cheeks
  | "flush" // the face goes red from the chin up
  | "steam" // puffs from both sides of the head
  | "thumb" // a fist rises from below the tile, thumb up
  | "party-hat" // a small hat tipped to one side
  | "horn" // a party horn unrolling from the lips
  | "confetti" // falling around the face and above the tile
  | "sweat" // a drop sliding down the brow
  | "sunglasses" // dropped on from above
  | "kiss-heart" // a heart flying off the lips
  | "blush" // the cheeks go pink
  | "pick" // a fist rising to pick the nose
  | "shrug" // a flat hand palm up in each bottom corner
  | "yell-hands"; // a clawing hand in each bottom corner

/** How the whole face moves. Reduced motion holds it still. */
export type EmoteMotion =
  | "chuckle" // bobs up and down with each laugh
  | "sob" // heaves up and down
  | "rage" // trembles, fast
  | "nod" // one firm nod
  | "jolt" // jumps back in surprise
  | "bounce" // jumps for joy
  | "shiver" // a fast, small tremble
  | "tilt" // leans back, pleased with itself
  | "lean" // leans in
  | "yell" // swells, then vibrates
  | "none"; // the head stays still; only its parts move

export interface Emote {
  /** The eyes it draws instead of the player's, or `own` to keep theirs. */
  readonly eyes: ExpressionEyes | Avatar["eyes"] | "own";
  readonly mouth: ExpressionMouth | Avatar["mouth"];
  readonly extras: readonly EmoteExtra[];
  readonly motion: EmoteMotion;
  /** Brows turned about their inner end: up in the middle (negative) or down hard. */
  readonly browRot?: number;
  /** Brows moved down (positive) or up; -1.8 when not given, 0 with the player's own eyes. */
  readonly browLift?: number;
  /** A brow shape of its own, whatever the player's. */
  readonly browShape?: "straight";
  /** The emote draws its own nose (the nose pick). */
  readonly noNose?: boolean;
  /** How the bust (head and shoulders) moves apart from the whole, if it does. */
  readonly bust?: "shrug";
  /** How far the jaw drops. */
  readonly jaw?: number;
}

/** Each emote, as the user approved it on the avatar sheet. */
export const EMOTES: Readonly<Record<EmoteId, Emote>> = {
  laugh: { eyes: "squeezed", mouth: "laugh", extras: ["joy-tears"], motion: "chuckle" },
  cry: {
    eyes: "sobbing",
    mouth: "wail",
    extras: ["tear-streams"],
    motion: "sob",
    browRot: -14,
    browLift: -2.5,
  },
  angry: {
    eyes: "glare",
    mouth: "snarl",
    extras: ["flush", "steam"],
    motion: "rage",
    browRot: 16,
    browShape: "straight",
    browLift: 1.2,
  },
  "thumbs-up": { eyes: "happy", mouth: "grin", extras: ["thumb"], motion: "nod" },
  wow: { eyes: "wide", mouth: "gape", extras: [], motion: "jolt", browLift: -4.5 },
  party: {
    eyes: "happy",
    mouth: "pucker",
    extras: ["party-hat", "horn", "confetti"],
    motion: "bounce",
  },
  grimace: {
    eyes: "wide",
    mouth: "chatter",
    extras: ["sweat"],
    motion: "shiver",
    browRot: -12,
    browLift: -3,
  },
  cool: { eyes: "own", mouth: "smirk", extras: ["sunglasses"], motion: "tilt" },
  kiss: { eyes: "wink", mouth: "pucker", extras: ["kiss-heart", "blush"], motion: "lean" },
  pick: {
    eyes: "bored",
    mouth: "bored",
    extras: ["pick"],
    motion: "none",
    browLift: 0.9,
    noNose: true,
  },
  shrug: {
    eyes: "rollside",
    mouth: "uhh",
    extras: ["shrug"],
    motion: "none",
    bust: "shrug",
    browLift: -4.6,
    browRot: -9,
  },
  yell: {
    eyes: "fury",
    mouth: "rage",
    extras: ["yell-hands"],
    motion: "yell",
    jaw: 7,
    browRot: 21,
    browLift: 2.6,
    browShape: "straight",
  },
};

/** Whether a reaction's id is one of the drawn emotes (rather than a phrase or an old emoji). */
export function isEmote(id: string): id is EmoteId {
  return (PICKER_EMOTES as readonly string[]).includes(id);
}

/**
 * The face an emote is drawn on: the player's own, except that an emote that
 * brings its own sunglasses takes theirs off first.
 */
export function emoteFace(avatar: Avatar, id: EmoteId): Avatar {
  return EMOTES[id].extras.includes("sunglasses") ? { ...avatar, glasses: "none" } : avatar;
}
