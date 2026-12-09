import { Schema } from "effect"
import { isDirtyDraft, type Draft } from "./drafts"
import type { LineEnding } from "./file"

/** The line ending as it is stored: the draft keeps the compact `lf` / `crlf` / `cr` form. */
export type StoredLineEnding = "lf" | "crlf" | "cr"

/** A text selection kept with a draft, as UTF-16 offsets into the draft. */
export interface StoredCursor {
  readonly start: number
  readonly end: number
}

export const StoredDraft = Schema.Struct({
  text: Schema.String,
  baseline: Schema.optional(Schema.String),
  lineEnding: Schema.optional(Schema.Literals(["lf", "crlf", "cr"])),
  encodingConfirmed: Schema.optional(Schema.Boolean),
  updated: Schema.Number,
  cursor: Schema.optional(
    Schema.Struct({
      start: Schema.Number,
      end: Schema.Number,
    }),
  ),
})

export const DraftsSchema = Schema.Struct({
  version: Schema.Literal(1),
  files: Schema.Record(Schema.String, StoredDraft),
})

export type StoredDraft = typeof StoredDraft.Type
export type Drafts = typeof DraftsSchema.Type

/**
 * The schema the host's store decodes with. The host replaces a struct field that fails to decode with its initial
 * value, so a strict schema would turn a newer `version` into 1 and one bad draft into an empty `files`, before the
 * plugin could see either. Both fields accept anything; `isKnownDrafts` and `decodeDrafts` do the validation.
 */
export const DraftsStoreSchema = Schema.Struct({
  version: Schema.Unknown,
  files: Schema.Unknown,
})

export const EMPTY_DRAFTS: Drafts = { version: 1, files: {} }

/** One row of the launcher's unsaved list. */
export interface UnsavedDraft {
  /** Workspace-relative path. */
  path: string
  /** When the draft last changed. */
  updated: number
  /** Approximate draft text size in bytes, for the row's size label. */
  size: number
  /** The draft belongs to a session that is no longer open. */
  closed?: boolean
}

/** Drafts beyond this count are not kept, matching the in-memory draft cap. */
export const PERSIST_FILE_LIMIT = 20
/** Storage is JSON over IPC, so it keeps less text than the in-memory draft store. */
export const PERSIST_SIZE_LIMIT = 2 * 1024 * 1024
/** Delay before a changed draft is written to storage. */
export const PERSIST_DEBOUNCE = 700

export function storedLineEnding(ending: LineEnding): StoredLineEnding {
  if (ending === "\r\n") return "crlf"
  if (ending === "\r") return "cr"

  return "lf"
}

export function lineEndingFromStored(ending: StoredLineEnding | undefined): LineEnding | undefined {
  if (ending === "crlf") return "\r\n"
  if (ending === "cr") return "\r"

  return ending === "lf" ? "\n" : undefined
}

/**
 * The draft as storage keeps it. Clean drafts and drafts with no text are not stored: the file on disk is already the
 * source of truth, and an absent entry is what makes a save or reload clear the stored draft.
 */
export function draftToStored(draft: Draft | undefined, cursor?: StoredCursor): StoredDraft | undefined {
  if (draft?.text === undefined) return undefined
  if (draft.text === (draft.baseline ?? draft.saved)) return undefined

  return {
    text: draft.text,
    updated: draft.updated ?? Date.now(),
    ...(draft.baseline !== undefined ? { baseline: draft.baseline } : {}),
    ...(draft.lineEnding !== undefined ? { lineEnding: storedLineEnding(draft.lineEnding) } : {}),
    ...(draft.encodingConfirmed !== undefined ? { encodingConfirmed: draft.encodingConfirmed } : {}),
    ...(cursor !== undefined ? { cursor } : {}),
  }
}

export function draftFromStored(stored: StoredDraft): Draft {
  const draft: Draft = {
    text: stored.text,
    updated: stored.updated,
  }

  if (stored.baseline !== undefined) draft.baseline = stored.baseline
  if (stored.lineEnding !== undefined) draft.lineEnding = lineEndingFromStored(stored.lineEnding)
  if (stored.encodingConfirmed !== undefined) draft.encodingConfirmed = stored.encodingConfirmed

  return draft
}

/** One in-memory draft's persisted form, with the time its text last changed rather than a later no-text patch. */
export interface DraftCandidate {
  readonly updated: number
  readonly stored: StoredDraft
}

/** The text a save, reload, or revert to the clean state cleared, and when. */
export interface ClearedPath {
  readonly at: number
  readonly text: string
}

/**
 * Whether a stored record is the copy a clear covered. Matching text is required so a save or revert in one session
 * does not remove a different draft another session still has for the same path.
 */
export function isClearedStored(cleared: ClearedPath | undefined, stored: StoredDraft) {
  return cleared !== undefined && stored.updated <= cleared.at && stored.text === cleared.text
}

/**
 * Picks the record a flush should keep for one path. A local candidate and the record already in storage compete by
 * text-change time, so a newer write from another window is not overwritten. A clear covers only the stored copy with
 * the same text; a newer write or another session's different draft is kept.
 */
export function resolveStoredDraft(
  current: StoredDraft | undefined,
  candidate: DraftCandidate | undefined,
  cleared: ClearedPath | undefined,
): StoredDraft | undefined {
  const newest =
    candidate !== undefined && (current === undefined || candidate.updated >= current.updated)
      ? candidate
      : current !== undefined
        ? { updated: current.updated, stored: current }
        : undefined

  return newest === undefined || isClearedStored(cleared, newest.stored) ? undefined : newest.stored
}

/** An estimate of the JSON storage an entry takes, in UTF-16 code units. */
export function storedDraftSize(stored: StoredDraft) {
  return ((stored.text.length + (stored.baseline?.length ?? 0)) * 2) + 80
}

/**
 * Merges a stored draft into the in-memory one. A dirty in-memory draft always wins: storage keeps one record per path,
 * so a newer stored copy can be another session's text, and replacing the user's unsaved work with it would be silent
 * data loss. A newer or equal clean in-memory draft also wins, and an empty stored text never replaces a non-empty one:
 * a corrupted or half-written entry must not erase work the user just typed. Returns the draft to install, or undefined
 * when the stored entry should be ignored.
 */
export function mergeStoredDraft(current: Draft | undefined, stored: StoredDraft): Draft | undefined {
  if (stored.baseline !== undefined && stored.text === stored.baseline) return undefined
  if (stored.text === "" && stored.baseline === undefined) return undefined
  if (isDirtyDraft(current)) return undefined
  if (current?.text !== undefined && (current.updated ?? 0) >= stored.updated) return undefined
  if (stored.text === "" && current?.text) return undefined

  return draftFromStored(stored)
}

/**
 * Keeps the newest drafts under the file and size caps. Clean entries cannot reach here (`draftToStored` drops them),
 * so the oldest draft is dropped first. A draft that exceeds the size cap on its own is dropped before that: it can
 * never be stored, and pruning oldest-first would let it evict every older draft before it is dropped itself.
 */
export function pruneStoredDrafts(
  files: Readonly<Record<string, StoredDraft>>,
  options: { maxFiles?: number; maxSize?: number } = {},
): Record<string, StoredDraft> {
  const maxFiles = options.maxFiles ?? PERSIST_FILE_LIMIT
  const maxSize = options.maxSize ?? PERSIST_SIZE_LIMIT
  const entries = Object.entries(files)
  const dropped = new Set<string>()

  const kept = entries.filter(([path, stored]) => {
    if (storedDraftSize(stored) <= maxSize) return true

    dropped.add(path)

    return false
  })

  let size = kept.reduce((total, [, stored]) => total + storedDraftSize(stored), 0)
  let count = kept.length

  for (const [path, stored] of kept.slice().sort((a, b) => (a[1].updated ?? 0) - (b[1].updated ?? 0))) {
    if (count <= maxFiles && size <= maxSize) break

    dropped.add(path)
    count -= 1
    size -= storedDraftSize(stored)
  }

  return Object.fromEntries(entries.filter(([path]) => !dropped.has(path)))
}

/**
 * What a flush needs from a persisted scope. `last` is the JSON the plugin last handed to the store; the store itself
 * owns the actual write.
 */
export interface DraftWriter {
  last?: string
  store: { set: (value: Drafts) => void }
}

export type DraftWriteResult = "unchanged" | "written" | "failed"

/**
 * Writes one scope's drafts. `last` advances only after the store accepted the value, so a write that throws is retried
 * on the next flush instead of being skipped as "already written".
 */
export function writeStoredDrafts(writer: DraftWriter, next: Drafts, serialized: string): DraftWriteResult {
  if (serialized === writer.last) return "unchanged"

  try {
    writer.store.set(next)
    writer.last = serialized
    return "written"
  } catch {
    writer.last = undefined
    return "failed"
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/**
 * Whether the store's value is one this build understands. An unknown version must not be written over: a downgrade
 * would otherwise replace a newer schema with this build's records and lose every draft it cannot read.
 */
export function isKnownDrafts(value: unknown) {
  if (value === undefined || value === null) return true

  return isRecord(value) && value.version === 1
}

/**
 * Deletes paths inside a store update. The version is checked here because an update queued before storage loaded
 * only now sees the stored value. Returns false, changing nothing, when that value is from an unknown version.
 */
export function deleteStoredDrafts(stored: unknown, paths: readonly string[]) {
  if (!isKnownDrafts(stored)) return false

  if (isRecord(stored) && isRecord(stored.files)) {
    for (const path of paths) delete stored.files[path]
  }

  return true
}

/**
 * Reads a stored value defensively: an unknown version reads as empty, and a bad entry is dropped on its own instead
 * of taking the whole record with it. A future version can migrate here when the schema changes.
 */
export function decodeDrafts(value: unknown): Drafts {
  if (value === undefined || value === null) return EMPTY_DRAFTS
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.files)) return EMPTY_DRAFTS

  const kept: Array<[string, StoredDraft]> = []

  for (const [path, entry] of Object.entries(value.files)) {
    if (Schema.is(StoredDraft)(entry)) kept.push([path, entry])
  }

  return { version: 1, files: Object.fromEntries(kept) }
}
