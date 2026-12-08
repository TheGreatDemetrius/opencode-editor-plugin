import type { MountedSession } from "@opencode/plugin/gui"
import type { LineEnding } from "./file"

/** The operation a draft error came from, so the view can name the action that failed. */
export type DraftErrorAction = "load" | "save" | "reload"

export interface DraftError {
  action: DraftErrorAction
  message: string
}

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
  lineEnding?: LineEnding
  /** Set when the user chose to load a file past the large-file gate in this tab. */
  loadAnyway?: boolean
  saving?: boolean
  reloading?: boolean
  /** Token of the latest save or reload, so a late result cannot clear a newer draft. */
  operation?: number
  /** When the draft last changed, used to evict the oldest retained drafts first. */
  updated?: number
  /** Set after the user accepts the non-UTF-8 save warning for this loaded content. */
  encodingConfirmed?: boolean
  error?: DraftError
  /** Set when a save succeeded but the follow-up read failed, so the view may be stale. */
  refreshError?: string
  /** Set when the disk no longer matches the text just written. */
  stale?: boolean
  /** Set when a save finished while the screen moved, so the next mount should force a read. */
  refreshPending?: boolean
  /** The draft came back from storage after a restart; the first edit in this run clears it. */
  restored?: boolean
}

export function draftKey(session: MountedSession, tabId: string) {
  return `${session.key}\n${session.directory}\n${tabId}`
}

/** The key for the tab a session currently shows. Includes the directory, like `draftKey`. */
export function activeKey(session: MountedSession) {
  return `${session.key}\n${session.directory}`
}

export interface DraftKeyParts {
  sessionKey: string
  directory: string
  tabId: string
}

/**
 * Splits a `draftKey` back into its session, directory and tab. The tab id is after the last newline and the directory
 * between the last two, so a session key that itself contains a newline (a server and session id) stays intact.
 */
export function splitDraftKey(key: string): DraftKeyParts | undefined {
  const tab = key.lastIndexOf("\n")
  if (tab === -1) return undefined

  const directory = key.lastIndexOf("\n", tab - 1)
  if (directory === -1) return undefined

  return {
    sessionKey: key.slice(0, directory),
    directory: key.slice(directory + 1, tab),
    tabId: key.slice(tab + 1),
  }
}

/** Keys of the form `${session.key}\n…` whose session is no longer open. */
export function closedScopeKeys(keys: readonly string[], sessions: readonly { key: string }[]) {
  if (sessions.length === 0) return []

  const open = new Set(sessions.map((session) => session.key))

  return keys.filter((key) => {
    const split = key.lastIndexOf("\n")

    return split === -1 || !open.has(key.slice(0, split))
  })
}

/** Whether the draft has text that differs from the content it started from. */
export function isDirtyDraft(draft: Draft | undefined, disk = "") {
  return draft?.text !== undefined && draft.text !== (draft.baseline ?? draft.saved ?? disk)
}

/**
 * Whether a save or reload still owns the draft. Its text may be empty for a moment (a save clears it before the
 * follow-up read), so it must survive a sweep or eviction until the operation finishes updating it.
 */
export function isBusyDraft(draft: Draft | undefined) {
  return draft?.saving === true || draft?.reloading === true
}

/** Approximate memory a draft retains, in UTF-16 bytes. */
export function draftSize(draft: Draft) {
  return ((draft.text?.length ?? 0) + (draft.baseline?.length ?? 0) + (draft.saved?.length ?? 0)) * 2
}

export const DRAFT_FILE_LIMIT = 20
export const DRAFT_SIZE_LIMIT = 10 * 1024 * 1024

export interface DraftEntry {
  key: string
  draft: Draft
  protected?: boolean
}

export interface DiscardOptions {
  /** Keep only drafts that came back from storage after a restart, matching the restore banner's "Discard all". */
  restoredOnly?: boolean
}

/**
 * Keys a discard may remove. A save or reload in flight owns its draft until it finishes, and "Discard all" in the
 * restore banner covers only the restored drafts, not ones typed in this run.
 */
export function discardableDraftKeys(entries: readonly DraftEntry[], options: DiscardOptions = {}) {
  return entries
    .filter(({ draft }) => !isBusyDraft(draft))
    .filter(({ draft }) => !options.restoredOnly || draft.restored === true)
    .map((entry) => entry.key)
}

export interface DraftEvictionPlan {
  /** Draft keys to remove, oldest clean first. */
  evict: string[]
  /** The caps are still exceeded and only dirty drafts remain, so nothing else was evicted. */
  blocked: boolean
}

/**
 * Chooses which retained drafts to evict to stay under the caps. Clean drafts go first, oldest first. Dirty drafts and
 * drafts with a save or reload in flight are never evicted: if only those remain, `blocked` reports it instead so the
 * caller can warn.
 */
export function planDraftEviction(
  entries: readonly DraftEntry[],
  options: { maxFiles?: number; maxSize?: number } = {},
): DraftEvictionPlan {
  const maxFiles = options.maxFiles ?? DRAFT_FILE_LIMIT
  const maxSize = options.maxSize ?? DRAFT_SIZE_LIMIT
  const evict: string[] = []

  let files = entries.length
  let size = entries.reduce((total, entry) => total + draftSize(entry.draft), 0)

  if (files <= maxFiles && size <= maxSize) return { evict, blocked: false }

  const candidates = entries
    .filter((entry) => !entry.protected)
    .map((entry) => ({ entry, keep: isDirtyDraft(entry.draft) || isBusyDraft(entry.draft) }))
    .sort((a, b) => {
      if (a.keep !== b.keep) return a.keep ? 1 : -1

      return (a.entry.draft.updated ?? 0) - (b.entry.draft.updated ?? 0)
    })

  for (const { entry, keep } of candidates) {
    if (files <= maxFiles && size <= maxSize) break
    if (keep) break

    evict.push(entry.key)
    files -= 1
    size -= draftSize(entry.draft)
  }

  return { evict, blocked: files > maxFiles || size > maxSize }
}

export interface DraftSessionScope {
  key: string
  directory?: string
}

/**
 * Finds clean drafts whose session closed or whose workspace directory moved. `key` is `draftKey`'s output, so the
 * session key and directory can be read back using the open sessions. Dirty drafts, and drafts with a save or reload in
 * flight, are always kept.
 */
export function staleDraftKeys(entries: readonly DraftEntry[], sessions: readonly DraftSessionScope[]) {
  if (sessions.length === 0) return []

  return entries
    .filter(({ key, draft }) => {
      if (isDirtyDraft(draft) || isBusyDraft(draft)) return false

      const session = sessions.find((candidate) => key.startsWith(`${candidate.key}\n`))

      if (!session) return true
      if (session.directory === undefined) return false

      const rest = key.slice(session.key.length + 1)
      const split = rest.lastIndexOf("\n")

      if (split === -1) return true

      return rest.slice(0, split) !== session.directory
    })
    .map((entry) => entry.key)
}
