import { describe, expect, test } from "bun:test"
import type { MountedSession } from "@opencode/plugin/gui"
import { draftKey, type Draft, type DraftEntry } from "./drafts"
import {
  collectUnsaved,
  pathKey,
  planScopeFlush,
  planScopeHydration,
  scopeKey,
  serverOfSessionKey,
  writeScopeDrafts,
  type ScopeWriteInput,
} from "./draft-scope"
import {
  EMPTY_DRAFTS,
  PERSIST_SIZE_LIMIT,
  type ClearedPath,
  type Drafts,
  type StoredDraft,
} from "./persistence"
import { fileTabId } from "./tabs"

const scope = { server: "server", directory: "/work" }

const keyOf = (sessionKey: string, path: string) =>
  draftKey({ key: sessionKey, directory: scope.directory } as MountedSession, fileTabId(path))

const entry = (key: string, draft: Draft): DraftEntry => ({ key, draft })

const stored = (patch: Partial<StoredDraft> = {}): StoredDraft => ({
  text: "mine",
  baseline: "base",
  updated: 2,
  ...patch,
})

const cleared = (at: number, text = "mine"): ClearedPath => ({ at, text })

describe("workspace keys", () => {
  test("compose the scope and path keys", () => {
    expect(scopeKey("server", "/work")).toBe("server\n/work")
    expect(pathKey("server", "/work", "src/a.ts")).toBe("server\n/work\nsrc/a.ts")
  })

  test("read the server from a session key with a newline", () => {
    expect(serverOfSessionKey("server\nsession")).toBe("server")
    expect(serverOfSessionKey("server")).toBe("server")
  })
})

describe("planScopeFlush", () => {
  test("keeps the copy whose text changed last when two sessions share a path", () => {
    const path = "src/a.ts"
    const first = keyOf("server\nfirst", path)
    const second = keyOf("server\nsecond", path)

    const plan = planScopeFlush({
      scope,
      entries: [
        entry(first, { text: "first", baseline: "base", updated: 30 }),
        entry(second, { text: "second", baseline: "base", updated: 10 }),
      ],
      stored: {},
      cursor: () => undefined,
      editedAt: (key) => (key === first ? 100 : 200),
      clearedPaths: new Map(),
    })

    expect(plan.files[path]).toMatchObject({ text: "second", updated: 200 })
    expect(plan.persistedPaths).toEqual([path])
  })

  test("a save clears another session's copy of the same text", () => {
    const path = "src/a.ts"
    const other = keyOf("server\nother", path)

    const plan = planScopeFlush({
      scope,
      entries: [entry(other, { text: "untouched", baseline: "base", updated: 200 })],
      stored: { [path]: stored({ text: "untouched", updated: 200 }) },
      cursor: () => undefined,
      editedAt: () => 200,
      clearedPaths: new Map([[pathKey(scope.server, scope.directory, path), cleared(300, "untouched")]]),
    })

    expect(plan.files).toEqual({})
    expect(plan.persistedPaths).toEqual([])
  })

  test("a save keeps another session's different draft", () => {
    const path = "src/a.ts"
    const other = keyOf("server\nother", path)

    const plan = planScopeFlush({
      scope,
      entries: [entry(other, { text: "untouched", baseline: "base", updated: 200 })],
      stored: { [path]: stored({ text: "untouched", updated: 200 }) },
      cursor: () => undefined,
      editedAt: () => 200,
      clearedPaths: new Map([[pathKey(scope.server, scope.directory, path), cleared(300, "saved")]]),
    })

    expect(plan.files[path]).toMatchObject({ text: "untouched", updated: 200 })
    expect(plan.persistedPaths).toEqual([path])
  })

  test("a save keeps a stored draft from a closed session with different text", () => {
    const path = "src/a.ts"

    const plan = planScopeFlush({
      scope,
      entries: [],
      stored: { [path]: stored({ text: "closed", updated: 100 }) },
      cursor: () => undefined,
      editedAt: () => undefined,
      clearedPaths: new Map([[pathKey(scope.server, scope.directory, path), cleared(200, "saved")]]),
    })

    expect(plan.files[path]).toMatchObject({ text: "closed", updated: 100 })
    expect(plan.persistedPaths).toEqual([path])
  })

  test("a clear does not resurrect an older stored record", () => {
    const path = "src/a.ts"

    const plan = planScopeFlush({
      scope,
      entries: [],
      stored: { [path]: stored({ updated: 100 }) },
      cursor: () => undefined,
      editedAt: () => undefined,
      clearedPaths: new Map([[pathKey(scope.server, scope.directory, path), cleared(200)]]),
    })

    expect(plan.files).toEqual({})
  })

  test("an edit after the clear keeps the path", () => {
    const path = "src/a.ts"
    const after = keyOf("server\nafter", path)

    const plan = planScopeFlush({
      scope,
      entries: [entry(after, { text: "new", baseline: "base", updated: 250 })],
      stored: {},
      cursor: () => undefined,
      editedAt: () => 250,
      clearedPaths: new Map([[pathKey(scope.server, scope.directory, path), cleared(200)]]),
    })

    expect(plan.files[path]).toMatchObject({ text: "new", updated: 250 })
  })

  test("drops an oversized draft without evicting the older ones", () => {
    const oldPath = "src/old.ts"
    const bigPath = "src/big.ts"
    const oldKey = keyOf("server\nold", oldPath)
    const bigKey = keyOf("server\nbig", bigPath)

    const plan = planScopeFlush({
      scope,
      entries: [
        entry(oldKey, { text: "kept", baseline: "base", updated: 1 }),
        entry(bigKey, { text: "x".repeat(PERSIST_SIZE_LIMIT), baseline: "base", updated: 2 }),
      ],
      stored: {},
      cursor: () => undefined,
      editedAt: (key) => (key === bigKey ? 2 : 1),
      clearedPaths: new Map(),
    })

    expect(plan.persistedPaths).toEqual([oldPath])
    expect(plan.droppedPaths).toEqual([bigPath])
  })

  test("keeps the cursor of the copy storage takes", () => {
    const path = "src/a.ts"
    const key = keyOf("server\none", path)

    const plan = planScopeFlush({
      scope,
      entries: [entry(key, { text: "mine", baseline: "base", updated: 5 })],
      stored: {},
      cursor: () => ({ start: 1, end: 3 }),
      editedAt: () => undefined,
      clearedPaths: new Map(),
    })

    expect(plan.files[path]?.cursor).toEqual({ start: 1, end: 3 })
  })

  test("keeps a draft whose path matches an Object.prototype member", () => {
    for (const path of ["toString", "valueOf", "constructor", "hasOwnProperty", "__proto__"]) {
      const plan = planScopeFlush({
        scope,
        entries: [entry(keyOf("server\none", path), { text: "mine", baseline: "base", updated: 5 })],
        stored: {},
        cursor: () => undefined,
        editedAt: () => 5,
        clearedPaths: new Map(),
      })

      expect(plan.persistedPaths).toEqual([path])
      expect(Object.hasOwn(plan.files, path)).toBe(true)
      expect(plan.files[path]).toMatchObject({ text: "mine", updated: 5 })
    }
  })

  test("keeps an Object.prototype name's record through the next flush", () => {
    const path = "__proto__"
    const key = keyOf("server\none", path)
    const first = planScopeFlush({
      scope,
      entries: [entry(key, { text: "mine", baseline: "base", updated: 5 })],
      stored: {},
      cursor: () => undefined,
      editedAt: () => 5,
      clearedPaths: new Map(),
    })

    const second = planScopeFlush({
      scope,
      entries: [],
      stored: first.files,
      cursor: () => undefined,
      editedAt: () => undefined,
      clearedPaths: new Map(),
    })

    expect(second.persistedPaths).toEqual([path])
    expect(Object.hasOwn(second.files, path)).toBe(true)
  })

  test("drops a clean draft for an Object.prototype name without throwing", () => {
    const path = "toString"
    const plan = planScopeFlush({
      scope,
      entries: [entry(keyOf("server\none", path), { text: "base", baseline: "base", updated: 5 })],
      stored: {},
      cursor: () => undefined,
      editedAt: () => 5,
      clearedPaths: new Map(),
    })

    expect(plan.persistedPaths).toEqual([])
    expect(plan.droppedPaths).toEqual([])
  })
})

describe("writeScopeDrafts", () => {
  test("defers while the store is not ready", () => {
    const calls: Drafts[] = []
    const input = {
      ready: false,
      known: true,
      disposed: false,
      store: {
        set: (value: Drafts) => {
          calls.push(value)
        },
      },
      next: EMPTY_DRAFTS,
    }

    expect(writeScopeDrafts(input)).toBe("deferred")
    expect(calls).toEqual([])
    expect(input.next).toBe(EMPTY_DRAFTS)
  })

  test("writes once and records the serialized value", () => {
    const calls: Drafts[] = []
    const input: ScopeWriteInput = {
      ready: true,
      known: true,
      disposed: false,
      store: {
        set: (value) => {
          calls.push(value)
        },
      },
      next: { version: 1, files: { "src/a.ts": stored() } },
    }

    expect(writeScopeDrafts(input)).toBe("written")
    expect(input.last).toBe(JSON.stringify(input.next))
    expect(writeScopeDrafts(input)).toBe("unchanged")
    expect(calls).toHaveLength(1)
  })

  test("clears last when the store throws, so the next flush retries", () => {
    const input: ScopeWriteInput = {
      ready: true,
      known: true,
      disposed: false,
      store: {
        set: () => {
          throw new Error("storage full")
        },
      },
      last: "old",
      next: EMPTY_DRAFTS,
    }

    expect(writeScopeDrafts(input)).toBe("failed")
    expect(input.last).toBeUndefined()
  })

  test("leaves a store from an unknown version untouched", () => {
    const calls: Drafts[] = []
    const input: ScopeWriteInput = {
      ready: true,
      known: false,
      disposed: false,
      store: {
        set: (value) => {
          calls.push(value)
        },
      },
      last: "old",
      next: { version: 1, files: { "src/a.ts": stored() } },
    }

    expect(writeScopeDrafts(input)).toBe("foreign")
    expect(calls).toEqual([])
    expect(input.last).toBe("old")
  })

  test("writes again once the store version is understood", () => {
    const calls: Drafts[] = []
    const input: ScopeWriteInput = {
      ready: true,
      known: false,
      disposed: false,
      store: {
        set: (value) => {
          calls.push(value)
        },
      },
      next: EMPTY_DRAFTS,
    }

    expect(writeScopeDrafts(input)).toBe("foreign")

    input.known = true

    expect(writeScopeDrafts(input)).toBe("written")
    expect(calls).toEqual([EMPTY_DRAFTS])
  })
})

describe("planScopeHydration", () => {
  const sessionKey = "server\none"

  test("installs stored drafts and marks only ones older than the run as restored", () => {
    const files = {
      "old.ts": stored({ text: "old", updated: 100, cursor: { start: 1, end: 2 } }),
      "new.ts": stored({ text: "new", updated: 2000 }),
      "clean.ts": stored({ text: "same", baseline: "same", updated: 100 }),
      "cleared.ts": stored({ text: "gone", updated: 100 }),
    }
    const plan = planScopeHydration({
      sessionKey,
      scope,
      files,
      clearedPaths: new Map([[pathKey(scope.server, scope.directory, "cleared.ts"), cleared(100, "gone")]]),
      runStartedAt: 1000,
      current: () => undefined,
    })

    expect(plan.drafts.map(({ key }) => key)).toEqual([keyOf(sessionKey, "old.ts"), keyOf(sessionKey, "new.ts")])
    expect(plan.drafts[0]?.draft).toMatchObject({ text: "old", restored: true })
    expect(plan.drafts[0]?.cursor).toEqual({ start: 1, end: 2 })
    expect(plan.drafts[1]?.draft).toMatchObject({ text: "new" })
    expect(plan.drafts[1]?.draft.restored).toBeUndefined()
    expect(plan.restored).toBe(1)
  })

  test("hydrates a stored draft another session cleared with different text", () => {
    const plan = planScopeHydration({
      sessionKey,
      scope,
      files: { "kept.ts": stored({ text: "kept", updated: 100 }) },
      clearedPaths: new Map([[pathKey(scope.server, scope.directory, "kept.ts"), cleared(200, "saved")]]),
      runStartedAt: 1000,
      current: () => undefined,
    })

    expect(plan.drafts.map(({ key }) => key)).toEqual([keyOf(sessionKey, "kept.ts")])
    expect(plan.drafts[0]?.draft).toMatchObject({ text: "kept", restored: true })
  })

  test("keeps a newer in-memory draft", () => {
    const key = keyOf(sessionKey, "old.ts")
    const plan = planScopeHydration({
      sessionKey,
      scope,
      files: { "old.ts": stored({ text: "stored", updated: 100 }) },
      clearedPaths: new Map(),
      runStartedAt: 1000,
      current: (candidate) => (candidate === key ? { text: "newer", baseline: "base", updated: 500 } : undefined),
    })

    expect(plan.drafts).toEqual([])
    expect(plan.restored).toBe(0)
  })

  test("keeps a dirty in-memory draft instead of a newer stored copy", () => {
    const key = keyOf(sessionKey, "dirty.ts")
    const plan = planScopeHydration({
      sessionKey,
      scope,
      files: { "dirty.ts": stored({ text: "other session", updated: 200 }) },
      clearedPaths: new Map(),
      runStartedAt: 1000,
      current: (candidate) => (candidate === key ? { text: "mine", baseline: "base", updated: 100 } : undefined),
    })

    expect(plan.drafts).toEqual([])
    expect(plan.restored).toBe(0)
  })
})

describe("collectUnsaved", () => {
  const one = { key: "server\none", server: "server", directory: "/work" }
  const two = { key: "server\ntwo", server: "server", directory: "/work" }

  test("prefers a dirty in-memory draft over a newer stored record", () => {
    const path = "src/a.ts"
    const rows = collectUnsaved({
      session: one,
      entries: [entry(keyOf(one.key, path), { text: "memory", baseline: "base", updated: 300 })],
      stored: { [path]: stored({ text: "storage", updated: 900 }) },
      sessions: [one],
      openTabs: [],
      clearedPaths: new Map(),
    })

    expect(rows).toEqual([{ path, updated: 300, size: 12, closed: false }])
  })

  test("marks a draft whose session closed", () => {
    const path = "src/a.ts"
    const rows = collectUnsaved({
      session: one,
      entries: [entry(keyOf(two.key, path), { text: "mine", baseline: "base", updated: 100 })],
      stored: {},
      sessions: [one],
      openTabs: [],
      clearedPaths: new Map(),
    })

    expect(rows).toEqual([{ path, updated: 100, size: 8, closed: true }])
  })

  test("lists a stored draft whose tab is not open", () => {
    const path = "src/stored.ts"
    const rows = collectUnsaved({
      session: one,
      entries: [],
      stored: { [path]: stored({ text: "kept", updated: 400 }) },
      sessions: [one],
      openTabs: [],
      clearedPaths: new Map(),
    })

    expect(rows).toEqual([{ path, updated: 400, size: 8, closed: true }])
  })

  test("skips a stored record a save already cleared", () => {
    const path = "src/a.ts"
    const rows = collectUnsaved({
      session: one,
      entries: [],
      stored: { [path]: stored({ updated: 100 }) },
      sessions: [one],
      openTabs: [],
      clearedPaths: new Map([[pathKey(scope.server, scope.directory, path), cleared(200)]]),
    })

    expect(rows).toEqual([])
  })

  test("lists a stored draft another session cleared with different text", () => {
    const path = "src/a.ts"
    const rows = collectUnsaved({
      session: one,
      entries: [],
      stored: { [path]: stored({ text: "kept", updated: 100 }) },
      sessions: [one],
      openTabs: [],
      clearedPaths: new Map([[pathKey(scope.server, scope.directory, path), cleared(200, "saved")]]),
    })

    expect(rows).toEqual([{ path, updated: 100, size: 8, closed: true }])
  })

  test("sorts by the latest change", () => {
    const rows = collectUnsaved({
      session: one,
      entries: [
        entry(keyOf(one.key, "src/a.ts"), { text: "a", baseline: "base", updated: 100 }),
        entry(keyOf(two.key, "src/b.ts"), { text: "bb", baseline: "base", updated: 500 }),
      ],
      stored: {},
      sessions: [one, two],
      openTabs: [],
      clearedPaths: new Map(),
    })

    expect(rows.map((row) => row.path)).toEqual(["src/b.ts", "src/a.ts"])
  })
})
