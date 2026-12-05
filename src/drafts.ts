import type { MountedSession } from "@opencode/plugin/gui"

/**
 * Edits kept for one editor tab. `text` is the draft; when it is absent the tab shows the loaded file.
 * `baseline` is the text the user started from, so a file changed on disk can be told apart from an edit.
 */
export interface Draft {
  text?: string
  baseline?: string
  saving?: boolean
  error?: string
}

export function draftKey(session: MountedSession, tabId: string) {
  return `${session.key}\n${session.directory}\n${tabId}`
}
