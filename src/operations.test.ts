import { describe, expect, test } from "bun:test"
import type { ConfirmOptions, SelectOptions } from "@opencode/plugin/gui"
import type { Draft } from "./drafts"
import {
  reloadFile,
  saveFile,
  type FileStateLike,
  type SaveContext,
} from "./operations"
import { draftToStored } from "./persistence"

type Choice = "overwrite" | "reload" | null

interface HarnessState {
  draft: Draft | undefined
  file: FileStateLike | undefined
  stillHere: boolean
  online: boolean
  outside: boolean
}

interface HarnessOptions {
  draft?: Draft
  file?: FileStateLike
  choice?: Choice
  confirm?: boolean
  stillHere?: boolean
  online?: boolean
  outside?: boolean
  onSync?: (call: number, state: HarnessState) => void | Promise<void>
  onWrite?: (text: string, state: HarnessState) => void | Promise<void>
  onSelect?: (state: HarnessState) => void
  onConfirm?: (state: HarnessState) => void
}

const text = (content: string, mimeType?: string): FileStateLike => ({
  content: { type: "text", content, mimeType },
})
const binary = (): FileStateLike => ({ content: { type: "binary", content: "" } })

function harness(options: HarnessOptions = {}) {
  const state: HarnessState = {
    draft: options.draft,
    file: options.file,
    stillHere: options.stillHere ?? true,
    online: options.online ?? true,
    outside: options.outside ?? false,
  }

  const updates: Partial<Draft>[] = []
  const writes: string[] = []
  const syncs: Array<{ force?: boolean; silent?: boolean }> = []
  const selects: SelectOptions<unknown>[] = []
  const confirms: ConfirmOptions[] = []

  const target: SaveContext = {
    draft: () => state.draft,
    update: (patch) => {
      updates.push(patch)
      state.draft = { ...state.draft, ...patch }
    },
    file: () => state.file,
    sync: async (next = {}) => {
      syncs.push(next)
      await options.onSync?.(syncs.length, state)
    },
    write: async (value) => {
      writes.push(value)
      await options.onWrite?.(value, state)
    },
    stillHere: () => state.stillHere,
    outside: () => state.outside,
    online: () => state.online,
    select: async <T,>(next: SelectOptions<T>) => {
      selects.push(next as SelectOptions<unknown>)
      options.onSelect?.(state)

      if (options.choice === null) return undefined

      return (options.choice ?? next.options[0]?.value) as T | undefined
    },
    confirm: async (next) => {
      confirms.push(next)
      options.onConfirm?.(state)

      return options.confirm ?? false
    },
    t: (key) => key,
  }

  return { target, state, updates, writes, syncs, selects, confirms }
}

describe("saveFile", () => {
  test("writes a changed draft and clears it", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
    })

    await saveFile(h.target)

    expect(h.writes).toEqual(["mine"])
    expect(h.syncs).toHaveLength(2)
    expect(h.updates.some((patch) => patch.saving === true)).toBe(true)
    expect(h.state.draft?.text).toBeUndefined()
    expect(h.state.draft?.baseline).toBeUndefined()
    expect(h.state.draft?.saved).toBeUndefined()
    expect(h.state.draft?.saving).toBe(false)
    expect(h.state.draft?.error).toBeUndefined()
    // The persisted record is derived from the draft, so a clean post-save draft leaves nothing to restore.
    expect(draftToStored(h.state.draft)).toBeUndefined()
  })

  test("clears an earlier error after a successful save", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old", error: { action: "save", message: "old" } },
      file: text("old"),
    })

    await saveFile(h.target)

    expect(h.writes).toEqual(["mine"])
    expect(h.state.draft?.error).toBeUndefined()
  })

  test("does nothing when the draft matches its baseline", async () => {
    const h = harness({
      draft: { text: "same", baseline: "same" },
      file: text("same"),
    })

    await saveFile(h.target)

    expect(h.writes).toEqual([])
    expect(h.syncs).toEqual([])
    expect(h.state.draft?.text).toBeUndefined()
    expect(h.state.draft?.baseline).toBeUndefined()
  })

  test("does nothing outside the workspace", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      outside: true,
    })

    await saveFile(h.target)

    expect(h.updates).toEqual([])
    expect(h.writes).toEqual([])
  })

  test("does nothing while offline", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      online: false,
    })

    await saveFile(h.target)

    expect(h.updates).toEqual([])
    expect(h.writes).toEqual([])
  })

  test("does nothing without draft text", async () => {
    const h = harness({
      draft: { baseline: "old" },
      file: text("old"),
    })

    await saveFile(h.target)

    expect(h.updates).toEqual([])
    expect(h.writes).toEqual([])
  })

  test("does nothing while a save is already running", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old", saving: true },
      file: text("old"),
    })

    await saveFile(h.target)

    expect(h.updates).toEqual([])
    expect(h.writes).toEqual([])
  })

  test("does nothing while a reload is running", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old", reloading: true },
      file: text("old"),
    })

    await saveFile(h.target)

    expect(h.updates).toEqual([])
    expect(h.writes).toEqual([])
  })

  test("reports a load error", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: { error: "disk error" },
    })

    await saveFile(h.target)

    expect(h.writes).toEqual([])
    expect(h.state.draft?.error).toEqual({ action: "load", message: "disk error" })
  })

  test("reports an unknown load state", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: undefined,
    })

    await saveFile(h.target)

    expect(h.writes).toEqual([])
    expect(h.state.draft?.error).toEqual({ action: "load", message: "editor.error" })
  })

  test("confirms before saving text with replacement characters", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "caf\uFFFD" },
      file: text("caf\uFFFD"),
      confirm: true,
    })

    await saveFile(h.target)

    expect(h.confirms).toHaveLength(1)
    expect(h.writes).toEqual(["mine"])
    expect(h.state.draft?.encodingConfirmed).toBe(true)
  })

  test("keeps the draft when the encoding confirmation is cancelled", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "caf\uFFFD" },
      file: text("caf\uFFFD"),
    })

    await saveFile(h.target)

    expect(h.confirms).toHaveLength(1)
    expect(h.writes).toEqual([])
    expect(h.state.draft?.text).toBe("mine")
    expect(h.state.draft?.saving).toBe(false)
    expect(h.state.draft?.encodingConfirmed).toBeUndefined()
  })

  test("confirms before saving a non-UTF-8 MIME charset", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "plain" },
      file: text("plain", "text/plain; charset=iso-8859-1"),
      confirm: true,
    })

    await saveFile(h.target)

    expect(h.confirms).toHaveLength(1)
    expect(h.writes).toEqual(["mine"])
  })

  test("does not confirm a clean UTF-8 file", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old", "text/plain; charset=utf-8"),
    })

    await saveFile(h.target)

    expect(h.confirms).toEqual([])
    expect(h.writes).toEqual(["mine"])
  })

  test("does not confirm again after an accepted warning", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old", encodingConfirmed: true },
      file: text("old", "text/plain; charset=iso-8859-1"),
    })

    await saveFile(h.target)

    expect(h.confirms).toEqual([])
    expect(h.writes).toEqual(["mine"])
  })

  test("asks before overwriting a changed file", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      onSync: (call, state) => {
        if (call === 1) state.file = text("theirs")
      },
      choice: "overwrite",
    })

    await saveFile(h.target)

    expect(h.selects).toHaveLength(1)
    expect(h.writes).toEqual(["mine"])
    expect(h.state.draft?.saved).toBeUndefined()
  })

  test("reloads instead of overwriting", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      onSync: (call, state) => {
        if (call === 1) state.file = text("theirs")
      },
      choice: "reload",
    })

    await saveFile(h.target)

    expect(h.selects).toHaveLength(1)
    expect(h.state.draft?.text).toBeUndefined()
    expect(h.state.draft?.baseline).toBeUndefined()
    expect(h.state.draft?.saved).toBeUndefined()
    expect(h.state.draft?.lineEnding).toBeUndefined()
    expect(h.state.draft?.saving).toBe(false)
  })

  test("asks again when the file changes after the first conflict check", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      onSync: (call, state) => {
        if (call === 1) state.file = text("theirs")
      },
      onSelect: (state) => {
        state.file = text("final")
      },
      choice: "overwrite",
    })

    await saveFile(h.target)

    expect(h.selects).toHaveLength(2)
    expect(h.writes).toEqual(["mine"])
  })

  test("re-reads the file after a conflict dialog", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      onSync: (call, state) => {
        if (call === 1) state.file = text("theirs")
      },
      choice: "overwrite",
    })

    await saveFile(h.target)

    // Initial load, the re-read after the dialog, and the refresh after the write.
    expect(h.syncs).toHaveLength(3)
    expect(h.writes).toEqual(["mine"])
  })

  test("does not re-read before writing when no dialog appeared", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
    })

    await saveFile(h.target)

    // The cache was still current: the initial load and the refresh after the write are enough.
    expect(h.syncs).toHaveLength(2)
    expect(h.writes).toEqual(["mine"])
  })

  test("catches a disk change made while the conflict dialog was open", async () => {
    let pending: FileStateLike | undefined

    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      onSync: (call, state) => {
        if (call === 1) state.file = text("theirs")
        if (call === 2 && pending) state.file = pending
      },
      // The file changes on disk while the user reads the dialog; the cache still shows the pre-dialog content.
      onSelect: () => {
        pending = text("newer")
      },
      choice: "overwrite",
    })

    await saveFile(h.target)

    // The re-read sees "newer", so the dialog opens again instead of overwriting it.
    expect(h.selects).toHaveLength(2)
    expect(h.writes).toEqual(["mine"])
  })

  test("writes without another prompt when the file reverts before the write", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      onSync: (call, state) => {
        if (call === 1) state.file = text("theirs")
      },
      onSelect: (state) => {
        state.file = text("old")
      },
      choice: "overwrite",
    })

    await saveFile(h.target)

    expect(h.selects).toHaveLength(1)
    expect(h.writes).toEqual(["mine"])
  })

  test("keeps the draft when the conflict dialog is cancelled", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      onSync: (call, state) => {
        if (call === 1) state.file = text("theirs")
      },
      choice: null,
    })

    await saveFile(h.target)

    expect(h.selects).toHaveLength(1)
    expect(h.writes).toEqual([])
    expect(h.state.draft?.text).toBe("mine")
    expect(h.state.draft?.saving).toBe(false)
  })

  test("does not write when the screen changes during the conflict dialog", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      onSync: (call, state) => {
        if (call === 1) state.file = text("theirs")
      },
      choice: "overwrite",
      onSelect: (state) => {
        state.stillHere = false
      },
    })

    await saveFile(h.target)

    expect(h.writes).toEqual([])
    expect(h.state.draft?.text).toBe("mine")
    expect(h.state.draft?.saving).toBe(false)
  })

  test("clears saved when the screen changes after the write", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      onWrite: (_text, state) => {
        state.stillHere = false
      },
    })

    await saveFile(h.target)

    expect(h.writes).toEqual(["mine"])
    expect(h.state.draft?.saved).toBeUndefined()
  })

  test("marks a refresh pending when the screen changes after the write", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      onWrite: (_text, state) => {
        state.stillHere = false
      },
    })

    await saveFile(h.target)

    expect(h.writes).toEqual(["mine"])
    expect(h.state.draft?.saved).toBeUndefined()
    expect(h.state.draft?.saving).toBe(false)
    expect(h.state.draft?.refreshPending).toBe(true)
  })

  test("clears a pending refresh when a save starts", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old", refreshPending: true },
      file: text("old"),
    })

    await saveFile(h.target)

    expect(h.state.draft?.refreshPending).toBe(false)
  })

  test("clears saved and reports a failed refresh", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      onSync: (call) => {
        if (call === 2) throw new Error("refresh failed")
      },
    })

    await saveFile(h.target)

    expect(h.writes).toEqual(["mine"])
    expect(h.state.draft?.saved).toBeUndefined()
    expect(h.state.draft?.stale).toBe(false)
    expect(h.state.draft?.refreshError).toBe("refresh failed")
  })

  test("warns when the disk changes again after the write", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      onSync: (call, state) => {
        if (call === 2) state.file = text("newer")
      },
    })

    await saveFile(h.target)

    expect(h.writes).toEqual(["mine"])
    expect(h.state.draft?.saved).toBeUndefined()
    expect(h.state.draft?.stale).toBe(true)
    expect(h.state.draft?.refreshError).toBeUndefined()
  })

  test("does not warn when the disk matches the write", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      onSync: (call, state) => {
        if (call === 2) state.file = text("mine")
      },
    })

    await saveFile(h.target)

    expect(h.writes).toEqual(["mine"])
    expect(h.state.draft?.stale).toBe(false)
    expect(h.state.draft?.refreshError).toBeUndefined()
  })

  test("keeps the newer draft when the user types during the write", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      onWrite: (_text, state) => {
        state.draft = { ...state.draft, text: "newer" }
      },
    })

    await saveFile(h.target)

    expect(h.writes).toEqual(["mine"])
    expect(h.state.draft?.text).toBe("newer")
    expect(h.state.draft?.baseline).toBe("mine")
    expect(h.state.draft?.saved).toBeUndefined()
    expect(h.state.draft?.saving).toBe(false)
  })

  test("keeps the user's undo when the draft returns to its baseline during the write", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      onWrite: (_text, state) => {
        // `editor.tsx` keeps the text while saving, so undoing to the old baseline is still a draft.
        state.draft = { ...state.draft, text: "old", baseline: "old", saved: undefined }
      },
    })

    await saveFile(h.target)

    expect(h.writes).toEqual(["mine"])
    expect(h.state.draft?.text).toBe("old")
    expect(h.state.draft?.baseline).toBe("mine")
    expect(h.state.draft?.saved).toBeUndefined()
    expect(h.state.draft?.saving).toBe(false)
  })

  test("drops a baseline left without text when the draft was cleared during the write", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      onWrite: (_text, state) => {
        state.draft = { ...state.draft, text: undefined, baseline: undefined, saved: undefined }
      },
    })

    await saveFile(h.target)

    expect(h.writes).toEqual(["mine"])
    expect(h.state.draft?.text).toBeUndefined()
    expect(h.state.draft?.baseline).toBeUndefined()
    expect(h.state.draft?.saved).toBeUndefined()
    expect(h.state.draft?.saving).toBe(false)
  })

  test("detects the disk line ending when the draft has none", async () => {
    const h = harness({
      draft: { text: "mine\nsecond", baseline: "old\n" },
      file: text("old\r\n"),
    })

    await saveFile(h.target)

    expect(h.writes).toEqual(["mine\r\nsecond"])
    expect(h.selects).toEqual([])
  })

  test("restores the draft line-ending style", async () => {
    const h = harness({
      draft: { text: "mine\nsecond", baseline: "old\n", lineEnding: "\r\n" },
      file: text("old\r\n"),
    })

    await saveFile(h.target)

    expect(h.writes).toEqual(["mine\r\nsecond"])
    expect(h.selects).toEqual([])
  })

  test("restores bare CR line endings", async () => {
    const h = harness({
      draft: { text: "mine\nsecond", baseline: "old\n", lineEnding: "\r" },
      file: text("old\r"),
    })

    await saveFile(h.target)

    expect(h.writes).toEqual(["mine\rsecond"])
    expect(h.selects).toEqual([])
  })

  test("adopts a line-ending-only disk change", async () => {
    const h = harness({
      draft: { text: "mine\nsecond", baseline: "old\n", lineEnding: "\n" },
      file: text("old\r\n"),
    })

    await saveFile(h.target)

    expect(h.writes).toEqual(["mine\r\nsecond"])
    expect(h.selects).toEqual([])
  })

  test("adopts a line-ending-only change to bare CR", async () => {
    const h = harness({
      draft: { text: "mine\nsecond", baseline: "old\n", lineEnding: "\n" },
      file: text("old\r"),
    })

    await saveFile(h.target)

    expect(h.writes).toEqual(["mine\rsecond"])
    expect(h.selects).toEqual([])
  })

  test("reports a write failure and keeps the draft", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      onWrite: () => {
        throw new Error("disk full")
      },
    })

    await saveFile(h.target)

    expect(h.state.draft?.error).toEqual({ action: "save", message: "disk full" })
    expect(h.state.draft?.text).toBe("mine")
    expect(h.state.draft?.saving).toBe(false)
  })

  test("reports a file that became binary", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      onSync: (call, state) => {
        if (call === 1) state.file = binary()
      },
    })

    await saveFile(h.target)

    expect(h.writes).toEqual([])
    expect(h.state.draft?.error).toEqual({ action: "save", message: "editor.binary" })
  })

  test("reports a file that disappeared", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      onSync: (call, state) => {
        if (call === 1) state.file = { notFound: true }
      },
    })

    await saveFile(h.target)

    expect(h.writes).toEqual([])
    expect(h.state.draft?.error).toEqual({ action: "save", message: "editor.missing" })
  })
})

describe("reloadFile", () => {
  test("reloads without a draft", async () => {
    const h = harness({
      file: text("old"),
      onSync: (_call, state) => {
        state.file = text("new")
      },
    })

    await reloadFile(h.target)

    expect(h.confirms).toEqual([])
    expect(h.syncs).toHaveLength(1)
    expect(h.state.draft?.text).toBeUndefined()
    expect(h.state.draft?.error).toBeUndefined()
  })

  test("clears the encoding confirmation, error, and refresh error", async () => {
    const h = harness({
      draft: {
        encodingConfirmed: true,
        error: { action: "reload", message: "old" },
        refreshError: "stale",
        stale: true,
        refreshPending: true,
      },
      file: text("old", "text/plain; charset=iso-8859-1"),
    })

    await reloadFile(h.target)

    expect(h.state.draft?.encodingConfirmed).toBeUndefined()
    expect(h.state.draft?.error).toBeUndefined()
    expect(h.state.draft?.refreshError).toBeUndefined()
    expect(h.state.draft?.stale).toBe(false)
    expect(h.state.draft?.refreshPending).toBe(false)
  })

  test("confirms before discarding a dirty draft", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      confirm: true,
    })

    await reloadFile(h.target)

    expect(h.confirms).toHaveLength(1)
    expect(h.syncs).toHaveLength(1)
    expect(h.state.draft?.text).toBeUndefined()
  })

  test("keeps the draft when the discard confirmation is cancelled", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      confirm: false,
    })

    await reloadFile(h.target)

    expect(h.confirms).toHaveLength(1)
    expect(h.syncs).toEqual([])
    expect(h.state.draft?.text).toBe("mine")
  })

  test("does not confirm when the draft matches its baseline", async () => {
    const h = harness({
      draft: { text: "old", baseline: "old" },
      file: text("old"),
    })

    await reloadFile(h.target)

    expect(h.confirms).toEqual([])
    expect(h.syncs).toHaveLength(1)
    expect(h.state.draft?.text).toBeUndefined()
  })

  test("does nothing while a save is running", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old", saving: true },
      file: text("old"),
    })

    await reloadFile(h.target)

    expect(h.updates).toEqual([])
    expect(h.syncs).toEqual([])
  })

  test("does nothing while a reload is already running", async () => {
    let start!: () => void
    let release!: () => void
    const started = new Promise<void>((resolve) => (start = resolve))
    const gate = new Promise<void>((resolve) => (release = resolve))

    const h = harness({
      file: text("old"),
      onSync: async (_call, state) => {
        start()
        await gate
        state.file = text("new")
      },
    })

    const first = reloadFile(h.target)

    await started
    expect(h.state.draft?.reloading).toBe(true)

    const second = reloadFile(h.target)

    await second
    expect(h.syncs).toHaveLength(1)

    release()
    await first

    expect(h.syncs).toHaveLength(1)
    expect(h.state.draft?.reloading).toBe(false)
  })

  test("does not save while a reload is running", async () => {
    let start!: () => void
    let release!: () => void
    const started = new Promise<void>((resolve) => (start = resolve))
    const gate = new Promise<void>((resolve) => (release = resolve))

    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      confirm: true,
      onSync: async (_call, state) => {
        start()
        await gate
        state.file = text("new")
      },
    })

    const reload = reloadFile(h.target)

    await started
    await saveFile(h.target)

    expect(h.writes).toEqual([])
    expect(h.state.draft?.text).toBe("mine")

    release()
    await reload

    expect(h.state.draft?.text).toBeUndefined()
    expect(h.state.draft?.reloading).toBe(false)
  })

  test("does not reload while a save is writing", async () => {
    let start!: () => void
    let release!: () => void
    const started = new Promise<void>((resolve) => (start = resolve))
    const gate = new Promise<void>((resolve) => (release = resolve))

    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      onWrite: async () => {
        start()
        await gate
      },
    })

    const save = saveFile(h.target)

    await started
    await reloadFile(h.target)

    expect(h.syncs).toHaveLength(1)
    expect(h.confirms).toEqual([])

    release()
    await save

    expect(h.syncs).toHaveLength(2)
    expect(h.writes).toEqual(["mine"])
    expect(h.state.draft?.text).toBeUndefined()
  })

  test("keeps the newer draft when the user types during the reload", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      confirm: true,
      onSync: (_call, state) => {
        state.draft = { ...state.draft, text: "newer" }
      },
    })

    await reloadFile(h.target)

    expect(h.state.draft?.text).toBe("newer")
  })

  test("does not clear the draft when the screen changes", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      confirm: true,
      onSync: (_call, state) => {
        state.file = text("new")
        state.stillHere = false
      },
    })

    await reloadFile(h.target)

    expect(h.state.draft?.text).toBe("mine")
  })

  test("keeps the draft when a silent reload fails", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      confirm: true,
      onSync: (_call, state) => {
        state.file = { error: "disk error" }
      },
    })

    await reloadFile(h.target)

    expect(h.syncs).toHaveLength(1)
    expect(h.state.draft?.error).toEqual({ action: "reload", message: "disk error" })
    expect(h.state.draft?.text).toBe("mine")
    expect(h.state.draft?.reloading).toBe(false)
  })

  test("keeps the draft when a silent reload finds no file", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      confirm: true,
      onSync: (_call, state) => {
        state.file = { notFound: true }
      },
    })

    await reloadFile(h.target)

    expect(h.state.draft?.error).toEqual({ action: "reload", message: "editor.missing" })
    expect(h.state.draft?.text).toBe("mine")
    expect(h.state.draft?.reloading).toBe(false)
  })

  test("keeps the draft when a silent reload returns no content", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      confirm: true,
      onSync: (_call, state) => {
        state.file = undefined
      },
    })

    await reloadFile(h.target)

    expect(h.state.draft?.error).toEqual({ action: "reload", message: "editor.error" })
    expect(h.state.draft?.text).toBe("mine")
    expect(h.state.draft?.reloading).toBe(false)
  })

  test("does not treat a CRLF disk as a dirty draft", async () => {
    const h = harness({
      draft: { text: "old", baseline: "old" },
      file: text("old\r\n"),
    })

    await reloadFile(h.target)

    expect(h.confirms).toEqual([])
    expect(h.syncs).toHaveLength(1)
    expect(h.state.draft?.text).toBeUndefined()
    expect(h.state.draft?.error).toBeUndefined()
  })

  test("stores sync errors", async () => {
    const h = harness({
      draft: { text: "mine", baseline: "old" },
      file: text("old"),
      confirm: true,
      onSync: () => {
        throw new Error("offline")
      },
    })

    await reloadFile(h.target)

    expect(h.state.draft?.error).toEqual({ action: "reload", message: "offline" })
    expect(h.state.draft?.text).toBe("mine")
  })
})
