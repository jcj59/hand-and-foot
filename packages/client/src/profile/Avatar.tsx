/**
 * An avatar drawn: a head and shoulders on a rounded tile, put together from its
 * parts (`avatarArt.ts`). Plain SVG with no assets, so it scales from a chip to
 * the editor's preview.
 */
import { useId } from "react";
import { currentAvatar, type StoredAvatar } from "@hf/shared";
import { avatarArt } from "./avatarArt";
import { renderSvg } from "./svgNode";

export { BACKGROUND_COLORS } from "./avatarArt";

/** A React id made safe to use inside `url(#...)` and as an id prefix. */
export function svgIdOf(reactId: string): string {
  return `av${reactId.replace(/[^A-Za-z0-9_-]/g, "")}`;
}

/**
 * A face, `size` pixels across. With `label` it is an image of its own (the
 * editor's preview); without, it is decoration beside the name it belongs to.
 * A picture kept in the first version's parts is drawn in today's.
 */
export function AvatarFace({
  avatar: stored,
  size = 24,
  label,
  className = "",
}: {
  readonly avatar: StoredAvatar;
  readonly size?: number;
  readonly label?: string;
  readonly className?: string;
}): React.ReactElement {
  const avatar = currentAvatar(stored);
  // Each face has its own clips and light: ids are page-wide, and there are many faces.
  const id = svgIdOf(useId());
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      className={`shrink-0 ${className}`}
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
      data-avatar={Object.values(avatar).join(" ")}
    >
      {avatarArt(avatar, id).map((node, i) => renderSvg(node, i))}
    </svg>
  );
}
