/**
 * An emote drawn: the sender's own face with the emote's expression, hands and
 * props (`emoteArt.ts`). Plain SVG; the motion is CSS (`.emote-m-*` and
 * `.emote-p-*` in `index.css`), so reduced motion stops it there, and every
 * piece rests where the still picture has it, which is what a still face (the
 * picker) shows.
 */
import { useId } from "react";
import { currentAvatar, type StoredAvatar } from "@hf/shared";
import { svgIdOf } from "../profile/Avatar";
import { renderSvg } from "../profile/svgNode";
import { EMOTE_VIEW_BOX, emoteArt } from "./emoteArt";
import type { EmoteId } from "./emotes";

/**
 * The emote `id` on `avatar`'s face, filling its box. `still` draws it without
 * motion: the picker's pictures. (Reduced motion stills it in CSS.)
 */
export function EmoteFace({
  avatar: stored,
  id,
  still = false,
  className = "",
}: {
  readonly avatar: StoredAvatar;
  readonly id: EmoteId;
  readonly still?: boolean;
  readonly className?: string;
}): React.ReactElement {
  const avatar = currentAvatar(stored);
  const uid = svgIdOf(useId());
  return (
    <svg
      viewBox={EMOTE_VIEW_BOX}
      className={`overflow-visible ${className}`}
      aria-hidden
      data-emote={id}
      data-still={still ? "" : undefined}
      data-avatar={Object.values(avatar).join(" ")}
    >
      {emoteArt(avatar, id, !still, uid).map((node, i) => renderSvg(node, i))}
    </svg>
  );
}
