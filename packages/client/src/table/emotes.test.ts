import { describe, expect, it } from "vitest";
import { PICKER_EMOTES, defaultAvatar, type Avatar } from "@hf/shared";
import { EMOTES, emoteFace, isEmote } from "./emotes";

const plain: Avatar = { ...defaultAvatar("Ana"), glasses: "none" };

describe("the emotes", () => {
  it("are the picker's twelve, each as the approved avatar sheet has it", () => {
    expect(Object.keys(EMOTES)).toEqual([...PICKER_EMOTES]);
    // Pinned whole: each line is the sheet's own entry for that emote.
    expect(EMOTES).toEqual({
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
    });
  });

  it("are told from phrases, old emoji and ids this page does not know", () => {
    for (const id of PICKER_EMOTES) expect(isEmote(id)).toBe(true);
    for (const id of ["nice", "oops", "fire", "pray", "wow-phrase", "yell2", "brand-new", ""]) {
      expect(isEmote(id)).toBe(false);
    }
  });
});

describe("the face an emote is drawn on", () => {
  it("is the player's own, glasses and all", () => {
    const glasses = { ...plain, glasses: "round" } as const;
    for (const id of PICKER_EMOTES.filter((e) => e !== "cool")) {
      expect(emoteFace(glasses, id)).toEqual(glasses);
    }
  });

  it("takes their glasses off for the emote that brings sunglasses", () => {
    expect(emoteFace({ ...plain, glasses: "shades" }, "cool")).toEqual(plain);
    expect(emoteFace({ ...plain, glasses: "round" }, "cool")).toEqual(plain);
  });
});
