// A player's picture: a head and shoulders put together from a fixed set of parts
// and colors, drawn as SVG by the client.
//
// Built from parts rather than uploaded, so there is no image to store, scale or
// moderate, and the whole picture is a handful of short ids, small enough to
// travel with every seat in `RoomInfo`. Like reactions, the lists only ever grow:
// an avatar chosen today must still be one tomorrow, so a part is never removed or
// renamed, and anything unrecognized is dropped rather than refused.
//
// The first pictures (2026-10) had five parts, with glasses among the eyes, a
// beard among the mouths and hats among the hair. Those are still accepted as
// they were stored (`LEGACY_AVATAR_PARTS`) and read as today's parts by
// `currentAvatar`, so nothing saved was ever rewritten.

/** Every part an avatar is made of, and the ids each may take. */
export const AVATAR_PARTS = {
  faceShape: ["round", "oval", "square", "heart"],
  skin: ["porcelain", "peach", "sand", "olive", "umber", "cocoa", "mint", "lilac"],
  nose: ["button", "line", "none"],
  eyes: [
    "open",
    "big",
    "sleepy",
    "wink",
    "happy",
    "lashes",
    "roll",
    "stars",
    "hearts",
    "spiral",
    "googly",
  ],
  eyeColor: ["brown", "hazel", "green", "blue", "gray"],
  brows: ["soft", "straight", "arched", "angled", "thin", "thick", "unibrow", "none"],
  glasses: ["none", "round", "square", "shades"],
  mouth: ["smile", "grin", "flat", "open", "tongue", "smirk"],
  hair: [
    "bald",
    "buzz",
    "crop",
    "swept",
    "curly",
    "afro",
    "bob",
    "bangs",
    "sidebangs",
    "long",
    "bun",
    "mohawk",
  ],
  hairColor: ["black", "brown", "auburn", "blonde", "gray", "pink", "blue"],
  facialHair: ["none", "stubble", "moustache", "goatee", "beard"],
  headwear: ["none", "cap", "beanie", "crown", "bow", "headphones"],
  outfit: ["tee", "hoodie", "collar", "sweater"],
  outfitColor: ["forest", "navy", "wine", "mustard", "charcoal", "cream", "coral", "lavender"],
  /** The tile behind the face. */
  background: ["teal", "sky", "violet", "rose", "amber", "lime", "slate", "coral"],
} as const;

export type AvatarPart = keyof typeof AVATAR_PARTS;
export const AVATAR_PART_NAMES = Object.keys(AVATAR_PARTS) as AvatarPart[];

/** One avatar: an id for each part. */
export type Avatar = { readonly [P in AvatarPart]: (typeof AVATAR_PARTS)[P][number] };

/** The five parts of the first pictures, exactly as they were stored. Never changes. */
export const LEGACY_AVATAR_PARTS = {
  background: ["teal", "sky", "violet", "rose", "amber", "lime", "slate", "coral"],
  skin: ["porcelain", "peach", "sand", "olive", "umber", "cocoa", "mint", "lilac"],
  eyes: ["dots", "round", "sleepy", "wink", "glasses", "shades", "stars", "lashes"],
  mouth: ["smile", "grin", "flat", "open", "tongue", "smirk", "moustache", "beard"],
  top: ["none", "short", "long", "bun", "curly", "cap", "beanie", "crown", "bow", "mohawk"],
} as const;

export type LegacyAvatarPart = keyof typeof LEGACY_AVATAR_PARTS;
const LEGACY_PART_NAMES = Object.keys(LEGACY_AVATAR_PARTS) as LegacyAvatarPart[];

/** A picture as the first version stored it. */
export type LegacyAvatar = {
  readonly [P in LegacyAvatarPart]: (typeof LEGACY_AVATAR_PARTS)[P][number];
};

/**
 * A picture as it may have been kept: today's parts, or the first five. Seat
 * records and match records written before the parts grew hold the latter.
 */
export type StoredAvatar = Avatar | LegacyAvatar;

/** Whether `value` is a plain object with exactly `table`'s parts, each a known id. */
function madeOf(value: unknown, table: Readonly<Record<string, readonly string[]>>): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const names = Object.keys(table);
  return (
    Object.keys(v).length === names.length &&
    names.every((part) => table[part]!.includes(v[part] as string))
  );
}

/** Whether an untyped value is an avatar made only of known parts, and nothing else. */
export function isAvatar(value: unknown): value is Avatar {
  return madeOf(value, AVATAR_PARTS);
}

/** Whether an untyped value is a picture in the first version's five parts. */
export function isLegacyAvatar(value: unknown): value is LegacyAvatar {
  return madeOf(value, LEGACY_AVATAR_PARTS);
}

/** The eyes, glasses and hair the first version's ids meant, in today's parts. */
const LEGACY_EYES: Record<LegacyAvatar["eyes"], Pick<Avatar, "eyes" | "glasses">> = {
  dots: { eyes: "open", glasses: "none" },
  round: { eyes: "big", glasses: "none" },
  sleepy: { eyes: "sleepy", glasses: "none" },
  wink: { eyes: "wink", glasses: "none" },
  glasses: { eyes: "open", glasses: "round" },
  shades: { eyes: "open", glasses: "shades" },
  stars: { eyes: "stars", glasses: "none" },
  lashes: { eyes: "lashes", glasses: "none" },
};
const LEGACY_TOP: Record<LegacyAvatar["top"], Pick<Avatar, "hair" | "headwear">> = {
  none: { hair: "bald", headwear: "none" },
  short: { hair: "swept", headwear: "none" },
  long: { hair: "long", headwear: "none" },
  bun: { hair: "bun", headwear: "none" },
  curly: { hair: "curly", headwear: "none" },
  cap: { hair: "crop", headwear: "cap" },
  beanie: { hair: "crop", headwear: "beanie" },
  crown: { hair: "crop", headwear: "crown" },
  bow: { hair: "crop", headwear: "bow" },
  mohawk: { hair: "mohawk", headwear: "none" },
};
/** The shirt each old background wore: its shoulders were a darker shade of it. */
const LEGACY_OUTFIT_COLOR: Record<Avatar["background"], Avatar["outfitColor"]> = {
  teal: "forest",
  sky: "navy",
  violet: "lavender",
  rose: "wine",
  amber: "mustard",
  lime: "forest",
  slate: "charcoal",
  coral: "coral",
};

/** A first-version picture in today's parts, as close to how it looked as they allow. */
export function fromLegacyAvatar(old: LegacyAvatar): Avatar {
  const beard = old.mouth === "moustache" || old.mouth === "beard";
  return inPartOrder({
    faceShape: "round",
    skin: old.skin,
    nose: "button",
    ...LEGACY_EYES[old.eyes],
    eyeColor: "brown",
    brows: "soft",
    mouth: beard ? "smile" : (old.mouth as Avatar["mouth"]),
    ...LEGACY_TOP[old.top],
    // The old mohawk was always pink; every other old hair was brown.
    hairColor: old.top === "mohawk" ? "pink" : "brown",
    facialHair: beard ? (old.mouth as Avatar["facialHair"]) : "none",
    outfit: "tee",
    outfitColor: LEGACY_OUTFIT_COLOR[old.background],
    background: old.background,
  });
}

/** `a` with its parts in `AVATAR_PARTS` order, as every avatar made here is. */
function inPartOrder(a: Avatar): Avatar {
  return copyParts<Avatar>(a, AVATAR_PART_NAMES);
}

/** A kept picture in today's parts: as it is, or read from the first version's. */
export function currentAvatar(stored: StoredAvatar): Avatar {
  return "top" in stored ? fromLegacyAvatar(stored) : stored;
}

/** Copies `value`'s parts named in `names`, so nothing else comes along. */
function copyParts<T>(value: object, names: readonly string[]): T {
  const v = value as Record<string, string>;
  const out: Record<string, string> = {};
  for (const part of names) out[part] = v[part]!;
  return out as T;
}

/**
 * An avatar from whatever a request carried, copied part by part so nothing else
 * comes along with it, in today's parts (an older page may still send the first
 * version's), or null when it is not one. A seat is never refused over a picture;
 * it simply goes without, and is drawn from the player's name instead.
 */
export function parseAvatar(value: unknown): Avatar | null {
  if (isAvatar(value)) return copyParts<Avatar>(value, AVATAR_PART_NAMES);
  if (isLegacyAvatar(value)) return fromLegacyAvatar(value);
  return null;
}

/** A hash of `seed` (FNV-1a), for `defaultAvatar`. */
function hashOf(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 0x01000193);
  return h;
}

/** A mulberry-style mix of `h` with `i`, so neighboring names differ in every pick. */
function pick<T>(h: number, i: number, ids: readonly T[]): T {
  let t = (h + Math.imul(i + 1, 0x6d2b79f5)) | 0;
  t = Math.imul(t ^ (t >>> 15), 1 | t);
  t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
  return ids[((t ^ (t >>> 14)) >>> 0) % ids.length]!;
}

/**
 * The avatar of someone who has not chosen one: picked from a hash of a seed (a
 * name, usually), so the same player looks the same on every screen and every
 * visit, and two players at a table rarely match. The first five picks are the
 * first version's, made exactly as before, so a name keeps its background, skin,
 * eyes, mouth and hair; the parts added since are picked after them, from the
 * calmer choices (no unibrow, no blue or pink hair).
 */
export function defaultAvatar(seed: string): Avatar {
  const h = hashOf(seed);
  const old = {} as Record<LegacyAvatarPart, string>;
  LEGACY_PART_NAMES.forEach((part, i) => {
    old[part] = pick(h, i, LEGACY_AVATAR_PARTS[part]);
  });
  const base = fromLegacyAvatar(old as LegacyAvatar);
  const at = LEGACY_PART_NAMES.length;
  return inPartOrder({
    ...base,
    faceShape: pick(h, at, AVATAR_PARTS.faceShape),
    nose: pick(h, at + 1, ["button", "line"] as const),
    eyeColor: pick(h, at + 2, AVATAR_PARTS.eyeColor),
    brows: pick(h, at + 3, ["soft", "straight", "arched", "angled", "thin", "thick"] as const),
    hairColor:
      base.hairColor === "pink"
        ? "pink"
        : pick(h, at + 4, ["black", "brown", "auburn", "blonde"] as const),
    outfit: pick(h, at + 5, AVATAR_PARTS.outfit),
  });
}
