import { describe, it, expect } from "vitest";
import {
  AVATAR_PART_NAMES,
  AVATAR_PARTS,
  LEGACY_AVATAR_PARTS,
  currentAvatar,
  defaultAvatar,
  fromLegacyAvatar,
  isAvatar,
  isLegacyAvatar,
  parseAvatar,
  type Avatar,
  type LegacyAvatar,
} from "./avatar";

const ANA: Avatar = {
  faceShape: "oval",
  skin: "peach",
  nose: "line",
  eyes: "big",
  eyeColor: "green",
  brows: "arched",
  glasses: "round",
  mouth: "grin",
  hair: "bun",
  hairColor: "auburn",
  facialHair: "none",
  headwear: "bow",
  outfit: "hoodie",
  outfitColor: "navy",
  background: "teal",
};

/** A picture as the first version stored it. */
const OLD_ANA: LegacyAvatar = {
  background: "teal",
  skin: "peach",
  eyes: "glasses",
  mouth: "grin",
  top: "bun",
};

describe("avatars", () => {
  it("are made of fifteen parts, each with a fixed list of ids that only grows", () => {
    expect(AVATAR_PART_NAMES).toEqual([
      "faceShape",
      "skin",
      "nose",
      "eyes",
      "eyeColor",
      "brows",
      "glasses",
      "mouth",
      "hair",
      "hairColor",
      "facialHair",
      "headwear",
      "outfit",
      "outfitColor",
      "background",
    ]);
    // Every id ever offered, pinned: an avatar someone chose must stay one.
    expect(AVATAR_PARTS).toEqual({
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
      background: ["teal", "sky", "violet", "rose", "amber", "lime", "slate", "coral"],
    });
    for (const part of AVATAR_PART_NAMES) {
      expect(new Set(AVATAR_PARTS[part]).size).toBe(AVATAR_PARTS[part].length);
    }
  });

  it("still know the first version's five parts, exactly as they were stored", () => {
    expect(LEGACY_AVATAR_PARTS).toEqual({
      background: ["teal", "sky", "violet", "rose", "amber", "lime", "slate", "coral"],
      skin: ["porcelain", "peach", "sand", "olive", "umber", "cocoa", "mint", "lilac"],
      eyes: ["dots", "round", "sleepy", "wink", "glasses", "shades", "stars", "lashes"],
      mouth: ["smile", "grin", "flat", "open", "tongue", "smirk", "moustache", "beard"],
      top: ["none", "short", "long", "bun", "curly", "cap", "beanie", "crown", "bow", "mohawk"],
    });
  });

  it("recognize an avatar of known parts, and nothing else", () => {
    expect(isAvatar(ANA)).toBe(true);
    expect(isAvatar(OLD_ANA)).toBe(false);
    expect(isLegacyAvatar(OLD_ANA)).toBe(true);
    expect(isLegacyAvatar(ANA)).toBe(false);
    for (const bad of [
      null,
      undefined,
      "teal",
      [],
      [ANA],
      // An array dressed up with the parts as named fields.
      Object.assign([], ANA),
      {},
      { ...ANA, eyes: "laser" },
      // An old id in today's part.
      { ...ANA, eyes: "dots" },
      { ...ANA, hair: undefined },
      { ...ANA, extra: "x" },
      { ...ANA, skin: 1 },
      // Both versions at once is neither.
      { ...ANA, top: "bun" },
      Object.fromEntries(Object.entries(ANA).filter(([k]) => k !== "mouth")),
    ]) {
      expect(isAvatar(bad), JSON.stringify(bad)).toBe(false);
      expect(parseAvatar(bad), JSON.stringify(bad)).toBeNull();
    }
    for (const bad of [{ ...OLD_ANA, top: "afro" }, { ...OLD_ANA, extra: "x" }, []]) {
      expect(isLegacyAvatar(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it("are copied out of a request part by part, or not at all", () => {
    expect(parseAvatar(ANA)).toEqual(ANA);
    expect(parseAvatar(ANA)).not.toBe(ANA);
    expect(parseAvatar("ana")).toBeNull();
    // A prototype carrying a part does not count as having it.
    expect(parseAvatar(Object.create(ANA))).toBeNull();
  });

  it("read a picture an older page sends, or a record kept, in today's parts", () => {
    const now = parseAvatar(OLD_ANA);
    expect(now).toEqual(fromLegacyAvatar(OLD_ANA));
    expect(isAvatar(now)).toBe(true);
    expect(currentAvatar(OLD_ANA)).toEqual(now);
    expect(currentAvatar(ANA)).toBe(ANA);
    expect(now).toEqual({
      faceShape: "round",
      skin: "peach",
      nose: "button",
      eyes: "open",
      eyeColor: "brown",
      brows: "soft",
      glasses: "round",
      mouth: "grin",
      hair: "bun",
      hairColor: "brown",
      facialHair: "none",
      headwear: "none",
      outfit: "tee",
      outfitColor: "forest",
      background: "teal",
    });
  });

  it("keep what every old id meant: glasses, a beard and a hat are their own parts now", () => {
    const old = (o: Partial<LegacyAvatar>) => fromLegacyAvatar({ ...OLD_ANA, ...o });
    const eyes = Object.fromEntries(
      LEGACY_AVATAR_PARTS.eyes.map((id) => {
        const a = old({ eyes: id });
        return [id, `${a.eyes} ${a.glasses}`];
      }),
    );
    expect(eyes).toEqual({
      dots: "open none",
      round: "big none",
      sleepy: "sleepy none",
      wink: "wink none",
      glasses: "open round",
      shades: "open shades",
      stars: "stars none",
      lashes: "lashes none",
    });
    const mouths = Object.fromEntries(
      LEGACY_AVATAR_PARTS.mouth.map((id) => {
        const a = old({ mouth: id });
        return [id, `${a.mouth} ${a.facialHair}`];
      }),
    );
    expect(mouths).toEqual({
      smile: "smile none",
      grin: "grin none",
      flat: "flat none",
      open: "open none",
      tongue: "tongue none",
      smirk: "smirk none",
      moustache: "smile moustache",
      beard: "smile beard",
    });
    const tops = Object.fromEntries(
      LEGACY_AVATAR_PARTS.top.map((id) => {
        const a = old({ top: id });
        return [id, `${a.hair} ${a.headwear} ${a.hairColor}`];
      }),
    );
    expect(tops).toEqual({
      none: "bald none brown",
      short: "swept none brown",
      long: "long none brown",
      bun: "bun none brown",
      curly: "curly none brown",
      cap: "crop cap brown",
      beanie: "crop beanie brown",
      crown: "crop crown brown",
      bow: "crop bow brown",
      mohawk: "mohawk none pink",
    });
    const shirts = LEGACY_AVATAR_PARTS.background.map((id) => old({ background: id }).outfitColor);
    expect(shirts).toEqual([
      "forest",
      "navy",
      "lavender",
      "wine",
      "mustard",
      "forest",
      "charcoal",
      "coral",
    ]);
    // Every old picture there could be is one today.
    for (const eye of LEGACY_AVATAR_PARTS.eyes)
      for (const mouth of LEGACY_AVATAR_PARTS.mouth)
        for (const top of LEGACY_AVATAR_PARTS.top)
          expect(isAvatar(old({ eyes: eye, mouth, top }))).toBe(true);
  });

  it("give everyone without one a face of their own, the same every time", () => {
    const names = ["Ana", "Ben", "Cal", "Dee", "Eve", "Fay", "Gus", "Hal"];
    const faces = names.map(defaultAvatar);
    for (const face of faces) expect(isAvatar(face)).toBe(true);
    expect(names.map(defaultAvatar)).toEqual(faces);
    // Different names mostly look different, and in more than one part.
    expect(new Set(faces.map((f) => JSON.stringify(f))).size).toBe(names.length);
    const differing = AVATAR_PART_NAMES.filter(
      (p) => defaultAvatar("Ana")[p] !== defaultAvatar("Anb")[p],
    );
    expect(differing.length).toBeGreaterThan(1);
    expect(isAvatar(defaultAvatar(""))).toBe(true);
  });

  it("list their parts in the table's order, however they were made", () => {
    const old = {
      background: "teal",
      skin: "cocoa",
      eyes: "shades",
      mouth: "beard",
      top: "cap",
    } as const;
    for (const a of [defaultAvatar("Ana"), fromLegacyAvatar(old), parseAvatar(old)!]) {
      expect(Object.keys(a)).toEqual([...AVATAR_PART_NAMES]);
    }
  });

  it("spread their default over the calm choices of every part", () => {
    const seen = Object.fromEntries(AVATAR_PART_NAMES.map((p) => [p, new Set<string>()]));
    for (let i = 0; i < 4_000; i++) {
      const face = defaultAvatar(`player-${i}`);
      for (const p of AVATAR_PART_NAMES) seen[p]!.add(face[p]);
    }
    const sorted = (p: (typeof AVATAR_PART_NAMES)[number]) => [...seen[p]!].sort();
    expect(sorted("faceShape")).toEqual([...AVATAR_PARTS.faceShape].sort());
    expect(sorted("skin")).toEqual([...AVATAR_PARTS.skin].sort());
    expect(sorted("background")).toEqual([...AVATAR_PARTS.background].sort());
    expect(sorted("outfit")).toEqual([...AVATAR_PARTS.outfit].sort());
    expect(sorted("eyeColor")).toEqual([...AVATAR_PARTS.eyeColor].sort());
    expect(sorted("nose")).toEqual(["button", "line"]);
    expect(sorted("brows")).toEqual(["angled", "arched", "soft", "straight", "thick", "thin"]);
    // The old mohawk stays pink; no other default hair is.
    expect(sorted("hairColor")).toEqual(["auburn", "black", "blonde", "brown", "pink"]);
    // The first version's picks, as before: every old eye, mouth and top turns up.
    expect(sorted("glasses")).toEqual(["none", "round", "shades"]);
    expect(sorted("facialHair")).toEqual(["beard", "moustache", "none"]);
    expect(sorted("headwear")).toEqual(["beanie", "bow", "cap", "crown", "none"]);
  });

  it("keep the first version's picks for every name", () => {
    // What the first version gave these names (computed by its code, pinned).
    const before: Record<string, LegacyAvatar> = {
      Ana: { background: "violet", skin: "olive", eyes: "shades", mouth: "beard", top: "bun" },
      Ben: { background: "violet", skin: "porcelain", eyes: "shades", mouth: "grin", top: "none" },
      Cal: { background: "violet", skin: "umber", eyes: "round", mouth: "tongue", top: "short" },
    };
    for (const [name, old] of Object.entries(before)) {
      const now = defaultAvatar(name);
      const was = fromLegacyAvatar(old);
      for (const part of [
        "background",
        "skin",
        "eyes",
        "glasses",
        "mouth",
        "facialHair",
        "hair",
        "headwear",
        "outfitColor",
      ] as const) {
        expect(now[part], `${name} ${part}`).toBe(was[part]);
      }
    }
  });
});
