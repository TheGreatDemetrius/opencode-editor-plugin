/** The narrowest the file list may become; matches the host's inner sidebar minimum. */
export const SPLIT_MIN = 200

/** The widest the file list may become, however wide the panel is. */
export const SPLIT_MAX = 480

/** The width the list returns to on a double-click. */
export const SPLIT_DEFAULT = 240

/** The room the editor keeps to the side of the file list. */
export const SPLIT_MAIN = 200

export interface SplitBounds {
  readonly min: number
  readonly max: number
}

/** Clamps a file list width to `bounds`, rounding to a whole pixel. */
export function clampWidth(width: number, bounds: SplitBounds): number {
  return Math.min(bounds.max, Math.max(bounds.min, Math.round(width)))
}

/**
 * The file list width after its divider moves `delta` pixels.
 *
 * The divider sits between the list and the editor, so dragging toward the panel's start edge widens a list on the
 * `start` side and narrows one on the `end` side. In a right-to-left layout the pointer's physical move is mirrored.
 */
export function resizeWidth(
  start: number,
  delta: number,
  side: "start" | "end",
  bounds: SplitBounds,
  rtl = false,
): number {
  const move = rtl ? -delta : delta

  return clampWidth(side === "start" ? start + move : start - move, bounds)
}
