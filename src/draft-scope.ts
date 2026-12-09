import { isDirtyDraft, splitDraftKey, type Draft, type DraftEntry } from "./drafts"
import {
  draftToStored,
  isClearedStored,
  mergeStoredDraft,
  pruneStoredDrafts,
  resolveStoredDraft,
  writeStoredDrafts,
  type ClearedPath,
  type Drafts,
  type DraftWriteResult,
  type StoredCursor,
  type StoredDraft,
  type UnsavedDraft,
} from "./persistence"
import { decodeFileTab, fileTabId } from "./tabs"

/** The workspace identity: the storage scope, and the key the restore count is kept under. */
export const scopeKey = (server: string, directory: string) => `${server}\n${directory}`

/** One file inside a workspace, for save and clear tombstones. */
export const pathKey = (server: string, directory: string, path: string) => `${scopeKey(server, directory)}\n${path}`

/** The server part of `${server id}\n${session id}`. */
export const serverOfSessionKey = (key: string) => {
  const split = key.lastIndexOf("\n")

  return split === -1 ? key : key.slice(0, split)
}

export interface DraftScope {
  readonly server: string
  readonly directory: string
}

export interface ScopeFlushInput {
  /** The workspace being flushed; entries from other workspaces are ignored. */
  scope: DraftScope
  /** Every in-memory draft, keyed by `draftKey`. */
  entries: readonly DraftEntry[]
  /** The records the workspace's store currently holds. */
  stored: Readonly<Record<string, StoredDraft>>
  /** The cursor kept for a draft key. */
  cursor: (key: string) => StoredCursor | undefined
  /** When the key's text last changed, falling back to the draft's own `updated`. */
  editedAt: (key: string) => number | undefined
  /** The cleared text per `pathKey`, so a save or reload hides only the copy it covered. */
  clearedPaths: ReadonlyMap<string, ClearedPath>
}

export interface ScopeFlushPlan {
  /** The records to write after newer copies, tombstones, and the storage caps. */
  files: Record<string, StoredDraft>
  /** Paths the caps dropped; a dirty draft for one is memory-only until a later flush. */
  droppedPaths: string[]
  /** Paths the plan keeps in storage. */
  persistedPaths: string[]
}

/** Chooses what one workspace keeps in storage, including drafts from sessions that closed in this run. */
export function planScopeFlush(input: ScopeFlushInput): ScopeFlushPlan {
  // A null prototype keeps root-level files named like an `Object.prototype` member (`toString`, `__proto__`) from
  // resolving to the inherited function on a lookup, or hitting the `__proto__` setter on a write.
  const files: Record<string, StoredDraft> = Object.assign(Object.create(null), input.stored)
  const touched = new Set<string>()
  /** The newest dirty copy per path, timed by when its text last changed. */
  const latest = new Map<string, { updated: number; stored: StoredDraft }>()

  for (const { key, draft } of input.entries) {
    const parts = splitDraftKey(key)

    if (
      !parts ||
      parts.directory !== input.scope.directory ||
      serverOfSessionKey(parts.sessionKey) !== input.scope.server
    ) {
      continue
    }

    const path = decodeFileTab(parts.tabId)
    if (path === undefined) continue

    touched.add(path)

    const stored = draftToStored(draft, input.cursor(key))
    if (stored === undefined) continue

    const updated = input.editedAt(key) ?? stored.updated
    const current = latest.get(path)

    if (current !== undefined && updated < current.updated) continue

    // The same path can have a copy in two sessions. The copy whose text changed last is the one storage keeps.
    latest.set(path, { updated, stored: stored.updated === updated ? stored : { ...stored, updated } })
  }

  const prefix = `${scopeKey(input.scope.server, input.scope.directory)}\n`

  // A path whose draft was cleared before its debounce still needs its stored entry removed.
  for (const key of input.clearedPaths.keys()) {
    if (key.startsWith(prefix)) touched.add(key.slice(prefix.length))
  }

  for (const path of touched) {
    const cleared = input.clearedPaths.get(pathKey(input.scope.server, input.scope.directory, path))
    const stored = resolveStoredDraft(files[path], latest.get(path), cleared)

    // A save or reload clears the stored copy it covered, even one another session still shows.
    if (stored !== undefined) files[path] = stored
    else delete files[path]
  }

  const pruned = pruneStoredDrafts(files)

  return {
    files: pruned,
    droppedPaths: Object.keys(files).filter((path) => !Object.hasOwn(pruned, path)),
    persistedPaths: Object.keys(pruned),
  }
}

export interface ScopeHydrationInput {
  /** The session whose draft keys are being installed. */
  sessionKey: string
  scope: DraftScope
  /** The stored records to consider. */
  files: Readonly<Record<string, StoredDraft>>
  clearedPaths: ReadonlyMap<string, ClearedPath>
  /** Drafts stored before this time count as restored, which the banner offers to discard. */
  runStartedAt: number
  /** The current in-memory draft for a key, if any. */
  current: (key: string) => Draft | undefined
}

export interface HydratedDraft {
  key: string
  draft: Draft
  /** The stored record's change time, kept so the next flush does not make an untouched copy look newer. */
  updated: number
  cursor?: StoredCursor
}

export interface ScopeHydrationPlan {
  drafts: HydratedDraft[]
  /** How many installed drafts predate this run. */
  restored: number
}

/**
 * Chooses which stored drafts to install for one session. A record a save already covered, a clean record, or one older
 * than the in-memory draft is skipped.
 */
export function planScopeHydration(input: ScopeHydrationInput): ScopeHydrationPlan {
  const prefix = `${input.sessionKey}\n${input.scope.directory}\n`
  const drafts: HydratedDraft[] = []
  let restored = 0

  for (const [path, stored] of Object.entries(input.files)) {
    const cleared = input.clearedPaths.get(pathKey(input.scope.server, input.scope.directory, path))

    // A save that finished while storage was loading is newer than the record being hydrated.
    if (isClearedStored(cleared, stored)) continue

    const key = `${prefix}${fileTabId(path)}`
    const next = mergeStoredDraft(input.current(key), stored)

    if (!next) continue

    // A draft stored before this run is what the banner offers to discard; one stored earlier in this run is already
    // the user's current work, so it must not claim to be "restored".
    const isRestored = stored.updated < input.runStartedAt

    drafts.push({
      key,
      draft: isRestored ? { ...next, restored: true } : next,
      updated: stored.updated,
      ...(stored.cursor !== undefined ? { cursor: stored.cursor } : {}),
    })

    if (isRestored) restored += 1
  }

  return { drafts, restored }
}

/** A session from the list: its directory lives under `location` until it is mounted. */
export interface UnsavedSession {
  readonly key: string
  readonly server: string
  readonly directory?: string
}

export interface CollectUnsavedInput {
  /** The session whose workspace the launcher lists. */
  session: UnsavedSession
  /** Every in-memory draft, keyed by `draftKey`. */
  entries: readonly DraftEntry[]
  /** The workspace's stored records, or undefined when its store is not open. */
  stored: Readonly<Record<string, StoredDraft>> | undefined
  /** Every open session in the app, for the `closed` flag. */
  sessions: readonly UnsavedSession[]
  /** The tab ids this session has open, for the `closed` flag of a storage-only draft. */
  openTabs: readonly string[]
  clearedPaths: ReadonlyMap<string, ClearedPath>
}

/** The launcher's unsaved list: dirty memory first, then records that only storage has. */
export function collectUnsaved(input: CollectUnsavedInput): UnsavedDraft[] {
  const rows = new Map<string, UnsavedDraft>()
  const { session } = input
  const directory = session.directory

  if (directory === undefined) return []

  const openSessions = new Set(
    input.sessions
      .filter((candidate) => candidate.server === session.server && candidate.directory === directory)
      .map((candidate) => candidate.key),
  )
  const openPaths = new Set(
    input.openTabs.flatMap((id) => {
      const path = decodeFileTab(id)

      return path === undefined ? [] : [path]
    }),
  )

  const known = new Set<string>()

  for (const { key, draft } of input.entries) {
    const parts = splitDraftKey(key)

    if (
      !parts ||
      parts.directory !== directory ||
      serverOfSessionKey(parts.sessionKey) !== session.server
    ) {
      continue
    }

    const path = decodeFileTab(parts.tabId)

    if (path === undefined) continue

    // Any in-memory draft, clean or dirty, is newer than what storage still holds for that path.
    known.add(path)

    if (!isDirtyDraft(draft)) continue

    const updated = draft.updated ?? 0
    const current = rows.get(path)

    if (current && current.updated > updated) continue

    rows.set(path, {
      path,
      updated,
      size: (draft.text?.length ?? 0) * 2,
      closed: !openSessions.has(parts.sessionKey),
    })
  }

  for (const [path, stored] of Object.entries(input.stored ?? {})) {
    if (rows.has(path) || known.has(path)) continue

    const cleared = input.clearedPaths.get(pathKey(session.server, directory, path))
    if (isClearedStored(cleared, stored)) continue

    rows.set(path, {
      path,
      updated: stored.updated,
      size: stored.text.length * 2,
      closed: !openPaths.has(path),
    })
  }

  return [...rows.values()].sort((a, b) => b.updated - a.updated)
}

export type ScopeWriteResult = "deferred" | "foreign" | DraftWriteResult

export interface ScopeWriteInput {
  /** False while the host is still loading the store; the flush retries later. */
  ready: boolean
  /** False when storage holds a version this build does not understand; writing would destroy it. */
  known: boolean
  /** The flush owner's teardown flag. A ready store still writes during teardown; only retries are suppressed. */
  disposed: boolean
  store: { set: (value: Drafts) => void }
  /** The JSON last written; advances when the store accepts a value. */
  last?: string
  next: Drafts
}

/**
 * Writes one workspace's drafts, or defers while the host is still loading them. `last` advances only after the store
 * accepted the value, so a write that throws is retried on the next flush instead of being skipped as "already written".
 * A store from an unknown version is left untouched so a downgrade does not overwrite newer drafts.
 */
export function writeScopeDrafts(input: ScopeWriteInput): ScopeWriteResult {
  if (!input.ready) return "deferred"
  if (!input.known) return "foreign"

  return writeStoredDrafts(input, input.next, JSON.stringify(input.next))
}
