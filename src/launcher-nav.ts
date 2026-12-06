/** The highlight a fresh result list starts with: its first entry. */
export function initialHighlight(results: readonly string[]): string | undefined {
  return results[0]
}

/**
 * The highlight after moving `delta` rows from `current`, clamped at both ends.
 *
 * With no current highlight, a downward move starts at the first result and an upward move at the last. A current
 * highlight that is no longer in the list counts as none.
 */
export function moveHighlight(
  results: readonly string[],
  current: string | undefined,
  delta: number,
): string | undefined {
  if (results.length === 0) return undefined

  const index = current === undefined ? -1 : results.indexOf(current)
  const start = index === -1 ? (delta > 0 ? 0 : results.length - 1) : index + delta

  return results[Math.max(0, Math.min(results.length - 1, start))]
}

/**
 * The highlight to open: `current` while it is still a result, otherwise the first result.
 *
 * Deriving it instead of resetting lets asynchronous results replace a stale highlight without an effect.
 */
export function selectedHighlight(results: readonly string[], current: string | undefined): string | undefined {
  if (current !== undefined && results.includes(current)) return current

  return results[0]
}
