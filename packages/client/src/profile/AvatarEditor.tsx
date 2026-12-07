/**
 * Choosing a picture: the face as it will be seen, and, folded away until wanted,
 * the parts under four tabs (Face, Eyes, Hair, Style), a row of choices for each
 * part, each choice drawn as the whole face with that one part changed, so a
 * player picks by looking rather than by reading names. Until they choose, the
 * face is the one their name gives them.
 */
import { useState } from "react";
import {
  AVATAR_PART_NAMES,
  AVATAR_PARTS,
  defaultAvatar,
  type Avatar,
  type AvatarPart,
} from "@hf/shared";
import { Segmented } from "../ui/Segmented";
import { AvatarFace } from "./Avatar";

const PART_LABEL: Record<AvatarPart, string> = {
  faceShape: "Face shape",
  skin: "Skin",
  nose: "Nose",
  eyes: "Eyes",
  eyeColor: "Eye color",
  brows: "Brows",
  glasses: "Glasses",
  mouth: "Mouth",
  hair: "Hair",
  hairColor: "Hair color",
  facialHair: "Facial hair",
  headwear: "Headwear",
  outfit: "Outfit",
  outfitColor: "Outfit color",
  background: "Background",
};

/** The parts under each tab, as the avatar sheet groups them. */
const TABS = [
  ["Face", ["faceShape", "skin", "nose", "mouth"]],
  ["Eyes", ["eyes", "eyeColor", "brows", "glasses"]],
  ["Hair", ["hair", "hairColor", "facialHair"]],
  ["Style", ["headwear", "outfit", "outfitColor", "background"]],
] as const satisfies readonly (readonly [string, readonly AvatarPart[]])[];
type Tab = (typeof TABS)[number][0];

/** A choice's name where its id does not read well. */
const NICE: Readonly<Record<string, string>> = { square: "soft square", sidebangs: "side bangs" };

/** A random avatar, for "Shuffle". `random` is injectable so a test can know what it gets. */
export function randomAvatar(random: () => number = Math.random): Avatar {
  const out = {} as Record<AvatarPart, string>;
  for (const part of AVATAR_PART_NAMES) {
    const ids = AVATAR_PARTS[part] as readonly string[];
    out[part] = ids[Math.floor(random() * ids.length)]!;
  }
  return out as Avatar;
}

export function AvatarEditor({
  name,
  avatar,
  onChange,
  random,
  open: embedded = false,
}: {
  /** What a face is drawn from until one is chosen. */
  readonly name: string;
  /** The chosen face, or null for none yet. */
  readonly avatar: Avatar | null;
  readonly onChange: (avatar: Avatar | null) => void;
  readonly random?: () => number;
  /**
   * Inside the player card: the rows of parts only, already open, since the card
   * shows the face and has its own Shuffle.
   */
  readonly open?: boolean;
}): React.ReactElement {
  const [toggled, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>("Face");
  const open = embedded || toggled;
  const face = avatar ?? defaultAvatar(name.trim());
  return (
    <section aria-label="Your picture" className="flex flex-col gap-3">
      <div className={`flex items-center gap-3 ${embedded ? "hidden" : ""}`}>
        <AvatarFace avatar={face} size={56} label="Your picture" />
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className="rounded border border-white/25 px-3 py-1 text-sm"
          >
            {open ? "Done" : "Change picture"}
          </button>
          {open && (
            <button
              type="button"
              onClick={() => onChange(randomAvatar(random))}
              className="rounded border border-white/25 px-3 py-1 text-sm"
            >
              Shuffle
            </button>
          )}
          {open && avatar && (
            <button
              type="button"
              onClick={() => onChange(null)}
              className="rounded border border-white/25 px-3 py-1 text-sm"
            >
              Use the one from my name
            </button>
          )}
        </div>
      </div>
      {open && (
        <Segmented
          label="Parts"
          hideLabel
          value={tab}
          options={TABS.map(([t]) => ({ value: t, label: t }))}
          onChange={setTab}
        />
      )}
      {open &&
        TABS.find(([t]) => t === tab)![1].map((part) => (
          <div
            key={part}
            role="group"
            aria-label={PART_LABEL[part]}
            className="flex flex-col gap-1"
          >
            <span className="text-xs text-white/60">{PART_LABEL[part]}</span>
            {/* One row that scrolls sideways, so a phone keeps every choice at a usable size. */}
            <div className="flex gap-1.5 overflow-x-auto pb-1">
              {(AVATAR_PARTS[part] as readonly Avatar[typeof part][]).map((id) => {
                const chosen = face[part] === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-label={`${PART_LABEL[part]}: ${NICE[id] ?? id}`}
                    aria-pressed={chosen}
                    onClick={() => onChange({ ...face, [part]: id })}
                    className={`shrink-0 rounded-xl p-0.5 ${chosen ? "ring-2 ring-amber-300" : "ring-1 ring-white/15"}`}
                  >
                    <AvatarFace avatar={{ ...face, [part]: id }} size={44} />
                  </button>
                );
              })}
            </div>
          </div>
        ))}
    </section>
  );
}
