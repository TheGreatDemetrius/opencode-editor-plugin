import type { MountedSession } from "@opencode/plugin/gui"

/**
 * Edits kept for one editor tab. `text` is the draft; when it is absent the tab shows the loaded file.
 * `baseline` is the text the user started from, so a file changed on disk can be told apart from an edit.
 * `text`, `baseline` and `saved` are always LF-normalized; only `lineEnding` records the disk format.
 */
export interface Draft {
  /** LF-normalized draft text. */
  text?: string
  /** LF-normalized text the draft started from. */
  baseline?: string
  /** LF-normalized text just written; shown until the post-save sync completes. */
  saved?: string
  /** On-disk line-ending style to restore when writing. */
  lineEnding?: "\n" | "\r\n"
  saving?: boolean
  error?: string
}

export function draftKey(session: MountedSession, tabId: string) {
  return `${session.key}\n${session.directory}\n${tabId}`
}
