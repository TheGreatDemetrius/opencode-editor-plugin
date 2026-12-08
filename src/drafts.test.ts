import { describe, expect, test } from "bun:test"
import type { MountedSession } from "@opencode/plugin/gui"
import {
  activeKey,
  closedScopeKeys,
  discardableDraftKeys,
  draftKey,
  draftSize,
  isBusyDraft,
  isDirtyDraft,
  planDraftEviction,
  splitDraftKey,
  staleDraftKeys,
} from "./drafts"

const session = (key: string, directory: string) => ({ key, directory }) as MountedSession

describe("draftKey", () => {
  test("includes the session key, directory, and tab id", () => {
    expect(draftKey(session("server\nsession", "/work"), "file:a.ts")).toBe(
      "server\nsession\n/work\nfile:a.ts",
    )
  })

  test("separates the same session key in different directories", () => {
    expect(draftKey(session("server\nsession", "/one"), "file:a.ts")).not.toBe(
      draftKey(session("server\nsession", "/two"), "file:a.ts"),
    )
  })

  test("separates different sessions", () => {
    expect(draftKey(session("server\none", "/work"), "file:a.ts")).not.toBe(
      draftKey(session("server\ntwo", "/work"), "file:a.ts"),
    )
  })

  test("separates different tabs", () => {
    expect(draftKey(session("server\nsession", "/work"), "file:a.ts")).not.toBe(
      draftKey(session("server\nsession", "/work"), "file:b.ts"),
    )
  })
})

describe("activeKey", () => {
  test("includes the directory like draftKey", () => {
    expect(activeKey(session("server\nsession", "/work"))).toBe("server\nsession\n/work")
  })

  test("separates the same session in different directories", () => {
    expect(activeKey(session("server\nsession", "/one"))).not.toBe(activeKey(session("server\nsession", "/two")))
  })
})

describe("splitDraftKey", () => {
  test("splits the session, directory, and tab from a key", () => {
    expect(splitDraftKey(draftKey(session("server\none", "/work"), "file:a.ts"))).toEqual({
      sessionKey: "server\none",
      directory: "/work",
      tabId: "file:a.ts",
    })
  })

  test("keeps a directory with a nested path intact", () => {
    expect(splitDraftKey("server\none\n/work/sub\nfile:a.ts")).toEqual({
      sessionKey: "server\none",
      directory: "/work/sub",
      tabId: "file:a.ts",
    })
  })

  test("rejects a key without a session and directory", () => {
    expect(splitDraftKey("file:a.ts")).toBeUndefined()
    expect(splitDraftKey("server\nfile:a.ts")).toBeUndefined()
  })
})

describe("closedScopeKeys", () => {
  test("keeps keys of open sessions", () => {
    expect(closedScopeKeys(["server\na\n/work", "server\nb\n/work"], [{ key: "server\na" }, { key: "server\nb" }])).toEqual(
      [],
    )
  })

  test("drops keys of a closed session", () => {
    expect(closedScopeKeys(["server\na\n/work", "server\nb\n/work"], [{ key: "server\na" }])).toEqual([
      "server\nb\n/work",
    ])
  })

  test("drops a key without a directory separator", () => {
    expect(closedScopeKeys(["malformed"], [{ key: "server\na" }])).toEqual(["malformed"])
  })

  test("does not prune before the open sessions are known", () => {
    expect(closedScopeKeys(["server\na\n/work"], [])).toEqual([])
  })
})

describe("isDirtyDraft", () => {
  test("is clean without draft text", () => {
    expect(isDirtyDraft(undefined)).toBe(false)
    expect(isDirtyDraft({})).toBe(false)
  })

  test("is clean when the text matches its baseline", () => {
    expect(isDirtyDraft({ text: "same", baseline: "same" })).toBe(false)
  })

  test("is dirty when the text differs from its baseline", () => {
    expect(isDirtyDraft({ text: "mine", baseline: "old" })).toBe(true)
  })

  test("compares with the disk when there is no baseline", () => {
    expect(isDirtyDraft({ text: "same" }, "same")).toBe(false)
    expect(isDirtyDraft({ text: "mine" }, "old")).toBe(true)
  })
})

describe("isBusyDraft", () => {
  test("is busy while saving or reloading", () => {
    expect(isBusyDraft({ saving: true })).toBe(true)
    expect(isBusyDraft({ reloading: true })).toBe(true)
  })

  test("is idle otherwise", () => {
    expect(isBusyDraft(undefined)).toBe(false)
    expect(isBusyDraft({})).toBe(false)
    expect(isBusyDraft({ text: "mine", baseline: "old" })).toBe(false)
  })
})

describe("discardableDraftKeys", () => {
  test("keeps every idle draft by default", () => {
    expect(
      discardableDraftKeys([
        { key: "dirty", draft: { text: "mine", baseline: "old" } },
        { key: "restored", draft: { text: "mine", restored: true } },
        { key: "clean", draft: {} },
      ]),
    ).toEqual(["dirty", "restored", "clean"])
  })

  test("never removes a draft with a save or reload in flight", () => {
    expect(
      discardableDraftKeys([
        { key: "saving", draft: { text: "mine", saving: true } },
        { key: "reloading", draft: { reloading: true } },
        { key: "idle", draft: { text: "mine" } },
      ]),
    ).toEqual(["idle"])
  })

  test("restoredOnly keeps the drafts that came back from storage", () => {
    expect(
      discardableDraftKeys(
        [
          { key: "restored", draft: { text: "mine", restored: true } },
          { key: "typed", draft: { text: "mine" } },
        ],
        { restoredOnly: true },
      ),
    ).toEqual(["restored"])
  })
})

describe("draftSize", () => {
  test("counts the retained text as UTF-16 bytes", () => {
    expect(draftSize({ text: "abc", baseline: "de", saved: "f" })).toBe(12)
  })

  test("is zero without retained text", () => {
    expect(draftSize({ error: { action: "save", message: "x" } })).toBe(0)
  })
})

describe("planDraftEviction", () => {
  test("evicts nothing under the caps", () => {
    const plan = planDraftEviction(
      [
        { key: "a", draft: { updated: 1 } },
        { key: "b", draft: { text: "draft", baseline: "base", updated: 2 } },
      ],
      { maxFiles: 2, maxSize: 100 },
    )

    expect(plan).toEqual({ evict: [], blocked: false })
  })

  test("evicts the oldest clean draft first", () => {
    const plan = planDraftEviction(
      [
        { key: "dirty", draft: { text: "dRAFT", baseline: "base", updated: 1 } },
        { key: "clean-new", draft: { encodingConfirmed: true, updated: 2 } },
        { key: "clean-old", draft: { updated: 1 } },
      ],
      { maxFiles: 2 },
    )

    expect(plan).toEqual({ evict: ["clean-old"], blocked: false })
  })

  test("evicts clean drafts before younger dirty ones", () => {
    const plan = planDraftEviction(
      [
        { key: "dirty", draft: { text: "mine", baseline: "old", updated: 1 } },
        { key: "clean", draft: { updated: 10 } },
      ],
      { maxFiles: 1 },
    )

    expect(plan).toEqual({ evict: ["clean"], blocked: false })
  })

  test("keeps every dirty draft and reports the cap", () => {
    const plan = planDraftEviction(
      [
        { key: "one", draft: { text: "1", baseline: "0", updated: 1 } },
        { key: "two", draft: { text: "2", baseline: "0", updated: 2 } },
      ],
      { maxFiles: 1 },
    )

    expect(plan).toEqual({ evict: [], blocked: true })
  })

  test("never evicts the protected draft", () => {
    const plan = planDraftEviction(
      [
        { key: "current", draft: { text: "mine", baseline: "old", updated: 1 }, protected: true },
        { key: "clean", draft: { updated: 2 } },
        { key: "other", draft: { text: "theirs", baseline: "old", updated: 3 } },
      ],
      { maxFiles: 1 },
    )

    expect(plan).toEqual({ evict: ["clean"], blocked: true })
  })

  test("keeps a clean draft whose save is in flight", () => {
    const plan = planDraftEviction(
      [
        { key: "busy", draft: { saved: "text", saving: true, updated: 1 } },
        { key: "clean", draft: { updated: 2 } },
      ],
      { maxFiles: 1 },
    )

    expect(plan).toEqual({ evict: ["clean"], blocked: false })
  })

  test("reports the cap when only in-flight drafts remain", () => {
    const plan = planDraftEviction(
      [
        { key: "saving", draft: { saved: "text", saving: true, updated: 1 } },
        { key: "reloading", draft: { reloading: true, updated: 2 } },
      ],
      { maxFiles: 1 },
    )

    expect(plan).toEqual({ evict: [], blocked: true })
  })

  test("evicts clean drafts until the size cap is met", () => {
    const plan = planDraftEviction(
      [
        { key: "big", draft: { text: "x".repeat(1000), baseline: "x".repeat(1000), updated: 1 } },
        { key: "dirty", draft: { text: "x", baseline: "", updated: 2 } },
      ],
      { maxFiles: 10, maxSize: 500 },
    )

    expect(plan).toEqual({ evict: ["big"], blocked: false })
  })
})

describe("staleDraftKeys", () => {
  const open = session("server\nsession", "/work")
  const key = (directory: string, tab = "file:a.ts") => draftKey(session("server\nsession", directory), tab)

  test("keeps clean drafts of open sessions in the same directory", () => {
    expect(staleDraftKeys([{ key: key("/work"), draft: {} }], [{ key: open.key, directory: "/work" }])).toEqual([])
  })

  test("evicts clean drafts of a closed session", () => {
    expect(staleDraftKeys([{ key: key("/work"), draft: {} }], [{ key: "other", directory: "/work" }])).toEqual([
      key("/work"),
    ])
  })

  test("keeps dirty drafts of a closed session", () => {
    const draft = { text: "mine", baseline: "old" }

    expect(staleDraftKeys([{ key: key("/work"), draft }], [{ key: "other", directory: "/work" }])).toEqual([])
  })

  test("evicts clean drafts when the session moved directories", () => {
    expect(staleDraftKeys([{ key: key("/old"), draft: {} }], [{ key: open.key, directory: "/new" }])).toEqual([
      key("/old"),
    ])
  })

  test("keeps dirty drafts when the session moved directories", () => {
    const draft = { text: "mine", baseline: "old" }

    expect(staleDraftKeys([{ key: key("/old"), draft }], [{ key: open.key, directory: "/new" }])).toEqual([])
  })

  test("keeps a saving draft of a closed session", () => {
    const draft = { saved: "mine", saving: true }

    expect(staleDraftKeys([{ key: key("/work"), draft }], [{ key: "other", directory: "/work" }])).toEqual([])
  })

  test("keeps a reloading draft when the session moved directories", () => {
    const draft = { reloading: true }

    expect(staleDraftKeys([{ key: key("/old"), draft }], [{ key: open.key, directory: "/new" }])).toEqual([])
  })

  test("does not prune while the session directory is unknown", () => {
    expect(staleDraftKeys([{ key: key("/work"), draft: {} }], [{ key: open.key }])).toEqual([])
  })

  test("does not prune before the open sessions are known", () => {
    expect(staleDraftKeys([{ key: key("/work"), draft: {} }], [])).toEqual([])
  })
})
