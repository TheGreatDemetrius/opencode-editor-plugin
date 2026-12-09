import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import type { Draft } from "./drafts"
import {
  EMPTY_DRAFTS,
  DraftsSchema,
  DraftsStoreSchema,
  deleteStoredDrafts,
  decodeDrafts,
  draftFromStored,
  draftToStored,
  isClearedStored,
  isKnownDrafts,
  lineEndingFromStored,
  mergeStoredDraft,
  pruneStoredDrafts,
  resolveStoredDraft,
  storedDraftSize,
  storedLineEnding,
  writeStoredDrafts,
  type ClearedPath,
  type Drafts,
  type DraftWriter,
  type StoredDraft,
} from "./persistence"

const stored = (patch: Partial<StoredDraft> = {}): StoredDraft => ({
  text: "mine",
  baseline: "old",
  updated: 2,
  ...patch,
})

describe("draft schema", () => {
  test("roundtrips the stored shape", () => {
    const value: Drafts = {
      version: 1,
      files: {
        "src/a.ts": {
          text: "new",
          baseline: "old",
          lineEnding: "crlf",
          encodingConfirmed: true,
          updated: 4,
          cursor: { start: 1, end: 3 },
        },
      },
    }

    expect(Schema.decodeSync(DraftsSchema)(Schema.encodeSync(DraftsSchema)(value))).toEqual(value)
  })

  test("reads an unknown version or a broken value as empty", () => {
    expect(decodeDrafts({ version: 2, files: {} })).toEqual(EMPTY_DRAFTS)
    expect(decodeDrafts({ version: 1, files: [] })).toEqual(EMPTY_DRAFTS)
    expect(decodeDrafts("not a store")).toEqual(EMPTY_DRAFTS)
    expect(decodeDrafts(undefined)).toEqual(EMPTY_DRAFTS)
  })

  test("keeps a valid value", () => {
    const value = { version: 1 as const, files: {} }

    expect(decodeDrafts(value)).toEqual(value)
  })

  test("drops only the entry that no longer decodes", () => {
    const value = {
      version: 1,
      files: {
        "src/ok.ts": { text: "keep", updated: 2 },
        "src/bad.ts": { text: 4, updated: 2 },
        "src/also-ok.ts": { text: "keep too", updated: 3 },
      },
    }

    expect(decodeDrafts(value)).toEqual({
      version: 1,
      files: {
        "src/ok.ts": { text: "keep", updated: 2 },
        "src/also-ok.ts": { text: "keep too", updated: 3 },
      },
    })
  })

  test("keeps paths named like an Object.prototype member", () => {
    const value = JSON.parse(
      '{"version":1,"files":{"__proto__":{"text":"mine","updated":1},"toString":{"text":"other","updated":2}}}',
    )

    expect(Object.keys(decodeDrafts(value).files)).toEqual(["__proto__", "toString"])
  })

  test("recognises the versions this build may write over", () => {
    expect(isKnownDrafts(undefined)).toBe(true)
    expect(isKnownDrafts(null)).toBe(true)
    expect(isKnownDrafts({ version: 1, files: {} })).toBe(true)
    expect(isKnownDrafts({ version: 2, files: {} })).toBe(false)
    expect(isKnownDrafts({ files: {} })).toBe(false)
    expect(isKnownDrafts("not a store")).toBe(false)
  })

  // The host swaps a field that fails to decode for its initial value, so the store schema must reject none.
  test("lets newer versions and bad entries through the store schema unchanged", () => {
    for (const value of [
      { version: 2, files: ["another shape"] },
      { version: 1, files: { "src/bad.ts": { text: 4 }, "src/ok.ts": { text: "keep", updated: 1 } } },
    ]) {
      expect(Schema.decodeUnknownSync(DraftsStoreSchema)(value)).toEqual(value)
    }
  })

  test("deletes stored paths only from a version it understands", () => {
    const known = { version: 1, files: { a: { text: "a", updated: 1 }, b: { text: "b", updated: 1 } } }

    expect(deleteStoredDrafts(known, ["a"])).toBe(true)
    expect(Object.keys(known.files)).toEqual(["b"])

    const newer = { version: 2, files: { a: "newer shape" } }

    expect(deleteStoredDrafts(newer, ["a"])).toBe(false)
    expect(newer.files).toEqual({ a: "newer shape" })
    expect(deleteStoredDrafts({ version: 2 }, ["a"])).toBe(false)
  })
})

describe("writeStoredDrafts", () => {
  test("writes a changed value and records the serialized form", () => {
    const calls: Drafts[] = []
    const writer: DraftWriter = {
      store: {
        set: (value) => {
          calls.push(value)
        },
      },
    }
    const next: Drafts = { version: 1, files: {} }
    const serialized = JSON.stringify(next)

    expect(writeStoredDrafts(writer, next, serialized)).toBe("written")
    expect(calls).toEqual([next])
    expect(writer.last).toBe(serialized)
  })

  test("skips a value that is already written", () => {
    const calls: Drafts[] = []
    const serialized = JSON.stringify(EMPTY_DRAFTS)
    const writer: DraftWriter = {
      last: serialized,
      store: {
        set: (value) => {
          calls.push(value)
        },
      },
    }

    expect(writeStoredDrafts(writer, EMPTY_DRAFTS, serialized)).toBe("unchanged")
    expect(calls).toEqual([])
  })

  test("clears last when the store throws, so the next flush retries", () => {
    const writer: DraftWriter = {
      last: "old",
      store: {
        set: () => {
          throw new Error("storage full")
        },
      },
    }
    const next: Drafts = { version: 1, files: {} }

    expect(writeStoredDrafts(writer, next, "next")).toBe("failed")
    expect(writer.last).toBeUndefined()
  })
})

describe("line endings", () => {
  test("maps between the draft and stored forms", () => {
    expect(storedLineEnding("\n")).toBe("lf")
    expect(storedLineEnding("\r\n")).toBe("crlf")
    expect(storedLineEnding("\r")).toBe("cr")
    expect(lineEndingFromStored("lf")).toBe("\n")
    expect(lineEndingFromStored("crlf")).toBe("\r\n")
    expect(lineEndingFromStored("cr")).toBe("\r")
    expect(lineEndingFromStored(undefined)).toBeUndefined()
  })
})

describe("draftToStored", () => {
  test("keeps a dirty draft with its format and cursor", () => {
    expect(
      draftToStored({ text: "mine", baseline: "old", lineEnding: "\r\n", encodingConfirmed: true, updated: 7 }, {
        start: 1,
        end: 2,
      }),
    ).toEqual({
      text: "mine",
      baseline: "old",
      lineEnding: "crlf",
      encodingConfirmed: true,
      updated: 7,
      cursor: { start: 1, end: 2 },
    })
  })

  test("drops a clean draft and one that was just saved", () => {
    expect(draftToStored({ text: "same", baseline: "same", updated: 1 })).toBeUndefined()
    expect(draftToStored({ text: undefined, saved: "saved", updated: 1 })).toBeUndefined()
    expect(draftToStored(undefined)).toBeUndefined()
  })

  test("keeps a draft cleared to empty text when it differs from its baseline", () => {
    expect(draftToStored({ text: "", baseline: "old", updated: 1 })).toEqual({
      text: "",
      baseline: "old",
      updated: 1,
    })
  })
})

describe("draftFromStored", () => {
  test("restores the draft fields", () => {
    expect(
      draftFromStored({
        text: "mine",
        baseline: "old",
        lineEnding: "cr",
        encodingConfirmed: true,
        updated: 2,
      }),
    ).toEqual({
      text: "mine",
      baseline: "old",
      lineEnding: "\r",
      encodingConfirmed: true,
      updated: 2,
    })
  })
})

describe("mergeStoredDraft", () => {
  test("installs a stored draft when memory has none", () => {
    expect(mergeStoredDraft(undefined, stored())).toEqual(draftFromStored(stored()))
  })

  test("keeps a newer in-memory draft", () => {
    const current: Draft = { text: "newer", baseline: "old", updated: 3 }

    expect(mergeStoredDraft(current, stored({ updated: 2 }))).toBeUndefined()
  })

  test("takes a stored draft that changed after a clean in-memory one", () => {
    const current: Draft = { text: "old", baseline: "old", updated: 1 }

    expect(mergeStoredDraft(current, stored({ updated: 2 }))).toEqual(draftFromStored(stored({ updated: 2 })))
  })

  test("keeps a dirty in-memory draft even when the stored one is newer", () => {
    const current: Draft = { text: "newer", baseline: "old", updated: 1 }

    expect(mergeStoredDraft(current, stored({ text: "theirs", updated: 2 }))).toBeUndefined()
  })

  test("does not restore a clean stored draft", () => {
    expect(mergeStoredDraft(undefined, stored({ text: "same", baseline: "same" }))).toBeUndefined()
    expect(mergeStoredDraft(undefined, stored({ text: "", baseline: undefined }))).toBeUndefined()
  })

  test("never replaces non-empty text with an empty stored draft", () => {
    const current: Draft = { text: "keep me", baseline: "old", updated: 1 }

    expect(mergeStoredDraft(current, stored({ text: "", updated: 9 }))).toBeUndefined()
  })
})

describe("isClearedStored", () => {
  const cleared = (at: number, text = "mine"): ClearedPath => ({ at, text })

  test("covers the same text at or before the clear", () => {
    expect(isClearedStored(cleared(3), stored({ updated: 2 }))).toBe(true)
    expect(isClearedStored(cleared(2), stored({ updated: 2 }))).toBe(true)
  })

  test("keeps a newer record", () => {
    expect(isClearedStored(cleared(3), stored({ updated: 4 }))).toBe(false)
  })

  test("keeps a different text", () => {
    expect(isClearedStored(cleared(3, "other"), stored({ updated: 2 }))).toBe(false)
  })

  test("keeps everything without a clear", () => {
    expect(isClearedStored(undefined, stored({ updated: 2 }))).toBe(false)
  })
})

describe("resolveStoredDraft", () => {
  const candidate = (updated: number, patch: Partial<StoredDraft> = {}) => ({
    updated,
    stored: stored({ updated, ...patch }),
  })
  const cleared = (at: number, text = "mine"): ClearedPath => ({ at, text })

  test("takes a local draft when there is no stored record", () => {
    expect(resolveStoredDraft(undefined, candidate(2), undefined)).toEqual(stored({ updated: 2 }))
  })

  test("keeps a newer stored record from another window", () => {
    const current = stored({ updated: 5, text: "other" })

    expect(resolveStoredDraft(current, candidate(2), undefined)).toEqual(current)
  })

  test("writes the newer local draft", () => {
    expect(resolveStoredDraft(stored({ updated: 1 }), candidate(3), undefined)).toEqual(stored({ updated: 3 }))
  })

  test("a save clears the record it covered", () => {
    expect(resolveStoredDraft(stored({ updated: 2 }), candidate(2), cleared(3))).toBeUndefined()
    expect(resolveStoredDraft(undefined, undefined, cleared(3))).toBeUndefined()
  })

  test("a save keeps another session's different draft", () => {
    expect(resolveStoredDraft(stored({ updated: 2, text: "theirs" }), undefined, cleared(3))).toEqual(
      stored({ updated: 2, text: "theirs" }),
    )
  })

  test("a save does not clear a record changed after it", () => {
    const current = stored({ updated: 5, text: "newer" })

    expect(resolveStoredDraft(current, undefined, cleared(3, "newer"))).toEqual(current)
  })

  test("an edit after the save keeps the draft", () => {
    expect(resolveStoredDraft(stored({ updated: 2 }), candidate(4), cleared(3))).toEqual(stored({ updated: 4 }))
  })
})

describe("pruneStoredDrafts", () => {
  test("keeps everything under the caps", () => {
    const files = { a: stored({ updated: 1 }), b: stored({ updated: 2 }) }

    expect(pruneStoredDrafts(files, { maxFiles: 2, maxSize: 10_000 })).toEqual(files)
  })

  test("drops the oldest drafts over the file cap", () => {
    const files = {
      oldest: stored({ updated: 1 }),
      middle: stored({ updated: 2 }),
      newest: stored({ updated: 3 }),
    }

    expect(Object.keys(pruneStoredDrafts(files, { maxFiles: 2 }))).toEqual(["middle", "newest"])
  })

  test("drops a draft larger than the size cap", () => {
    const big = stored({ text: "x".repeat(100), updated: 1 })

    expect(pruneStoredDrafts({ big }, { maxFiles: 10, maxSize: storedDraftSize(big) - 1 })).toEqual({})
  })

  test("drops oldest drafts until the size cap is met", () => {
    const old = stored({ text: "x".repeat(100), updated: 1 })
    const fresh = stored({ text: "y", baseline: "z", updated: 2 })
    const maxSize = storedDraftSize(fresh) + 10

    expect(pruneStoredDrafts({ old, fresh }, { maxFiles: 10, maxSize })).toEqual({ fresh })
  })

  test("keeps the older drafts when the newest one is larger than the cap", () => {
    const old = stored({ text: "old", baseline: "base", updated: 1 })
    const big = stored({ text: "x".repeat(100), updated: 2 })
    const maxSize = storedDraftSize(old) + 10

    expect(pruneStoredDrafts({ old, big }, { maxFiles: 10, maxSize })).toEqual({ old })
  })

  test("drops every oversized draft and keeps the ones that fit", () => {
    const old = stored({ text: "old", baseline: "base", updated: 1 })
    const firstBig = stored({ text: "x".repeat(100), updated: 2 })
    const secondBig = stored({ text: "y".repeat(100), updated: 3 })
    const maxSize = storedDraftSize(old) + 10

    expect(pruneStoredDrafts({ old, firstBig, secondBig }, { maxFiles: 10, maxSize })).toEqual({ old })
  })

  test("applies the file cap to the drafts that fit", () => {
    const big = stored({ text: "x".repeat(100), updated: 4 })
    const oldest = stored({ text: "old", baseline: "base", updated: 1 })
    const middle = stored({ text: "mid", baseline: "base", updated: 2 })
    const newest = stored({ text: "new", baseline: "base", updated: 3 })
    const maxSize = storedDraftSize(oldest) + storedDraftSize(middle) + 10
    const files = { big, oldest, middle, newest }

    expect(pruneStoredDrafts(files, { maxFiles: 2, maxSize })).toEqual({ middle, newest })
  })

  test("keeps a draft exactly at the size cap", () => {
    const exact = stored({ text: "x".repeat(100), updated: 1 })

    expect(pruneStoredDrafts({ exact }, { maxFiles: 10, maxSize: storedDraftSize(exact) })).toEqual({ exact })
  })

  test("keeps an empty set empty", () => {
    expect(pruneStoredDrafts({})).toEqual({})
  })
})
