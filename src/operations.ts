import type { ConfirmOptions, FileContent, SelectOptions } from "@opencode/plugin/gui"
import type { Draft } from "./drafts"
import { applyLineEnding, detectLineEnding, encodingRisk, normalizeNewlines, textOf } from "./file"

/** The parts of a file state the save and reload flows read. */
export interface FileStateLike {
  readonly content?: FileContent | undefined
  readonly notFound?: boolean | undefined
  readonly error?: string | undefined
}

/** What `saveFile` and `reloadFile` need from the open tab. */
export interface OperationBase {
  /** The current draft, or undefined when the tab has none. */
  readonly draft: () => Draft | undefined
  /** Merges a patch into the draft. */
  readonly update: (patch: Partial<Draft>) => void
  /** The file model's current state for the path. */
  readonly file: () => FileStateLike | undefined
  /** Loads the file; `force` reloads it. */
  readonly sync: (options?: { force?: boolean; silent?: boolean }) => Promise<void>
  /** Whether the tab's screen, session, and root still match where the operation started. */
  readonly stillHere: () => boolean
  /** Whether the path is outside the workspace. */
  readonly outside: () => boolean
  /** Whether the server is connected and compatible. */
  readonly online: () => boolean
  readonly select: <T>(options: SelectOptions<T>) => Promise<T | undefined>
  readonly confirm: (options: ConfirmOptions) => Promise<boolean>
  readonly t: (key: string) => string
}

/** What `saveFile` adds to `OperationBase`: the write itself. */
export interface SaveContext extends OperationBase {
  /** Writes UTF-8 text to the file. */
  readonly write: (text: string) => Promise<void>
}

/** What `reloadFile` needs. */
export type ReloadContext = OperationBase

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

const chooseConflict = (ctx: OperationBase) =>
  ctx.select<"overwrite" | "reload">({
    title: ctx.t("editor.conflict.title"),
    options: [
      {
        title: ctx.t("editor.conflict.overwrite"),
        description: ctx.t("editor.conflict.overwrite.description"),
        value: "overwrite",
      },
      {
        title: ctx.t("editor.conflict.reload"),
        description: ctx.t("editor.conflict.reload.description"),
        value: "reload",
      },
    ],
  })

export async function saveFile(ctx: SaveContext): Promise<void> {
  const draft = ctx.draft()

  if (draft?.saving || ctx.outside() || !ctx.online()) return
  if (draft?.text === undefined) return

  const initialState = ctx.file()
  const rawDisk = textOf(initialState?.content)

  if (rawDisk === undefined) {
    ctx.update({ error: initialState?.error ?? ctx.t("editor.error") })
    return
  }

  const disk = normalizeNewlines(rawDisk)
  const text = draft.text
  const baseline = draft.baseline ?? draft.saved ?? disk

  if (text === baseline) {
    ctx.update({
      text: undefined,
      baseline: undefined,
      saved: undefined,
      lineEnding: undefined,
      stale: false,
    })
    return
  }

  ctx.update({ saving: true, error: undefined, refreshError: undefined, stale: false })

  let lineEnding = draft.lineEnding ?? detectLineEnding(rawDisk)

  try {
    await ctx.sync({ force: true, silent: true })

    if (!ctx.stillHere()) {
      ctx.update({ saving: false })
      return
    }

    const latestState = ctx.file()

    if (latestState?.notFound) {
      ctx.update({ saving: false, error: ctx.t("editor.missing") })
      return
    }

    if (latestState?.error) {
      ctx.update({ saving: false, error: latestState.error })
      return
    }

    if (latestState?.content?.type !== "text") {
      ctx.update({ saving: false, error: ctx.t("editor.binary") })
      return
    }

    let checkedRaw = latestState.content.content
    let checked = normalizeNewlines(checkedRaw)
    let checkedMime = latestState.content.mimeType

    for (;;) {
      lineEnding = draft.lineEnding ?? detectLineEnding(checkedRaw)

      // A disk change that only switched line endings keeps the same text: adopt the new style.
      if (checked === baseline && detectLineEnding(checkedRaw) !== lineEnding) {
        lineEnding = detectLineEnding(checkedRaw)
      }

      if (checked !== baseline) {
        const choice = await chooseConflict(ctx)

        if (!ctx.stillHere()) {
          ctx.update({ saving: false })
          return
        }

        if (choice === undefined) {
          ctx.update({ saving: false })
          return
        }

        if (choice === "reload") {
          ctx.update({
            saving: false,
            text: undefined,
            baseline: undefined,
            saved: undefined,
            lineEnding: undefined,
            encodingConfirmed: undefined,
            stale: false,
          })
          return
        }
      }

      if (encodingRisk(checkedRaw, checkedMime) && !ctx.draft()?.encodingConfirmed) {
        const confirmed = await ctx.confirm({
          title: ctx.t("editor.encoding.title"),
          description: ctx.t("editor.encoding.description"),
          confirm: ctx.t("editor.encoding.confirm"),
        })

        if (!ctx.stillHere()) {
          ctx.update({ saving: false })
          return
        }

        if (!confirmed) {
          ctx.update({ saving: false })
          return
        }

        ctx.update({ encodingConfirmed: true })
      }

      if (!ctx.stillHere()) {
        ctx.update({ saving: false })
        return
      }

      // Re-read immediately before writing: a change during the dialogs must not be overwritten silently.
      const finalState = ctx.file()

      if (finalState?.notFound) {
        ctx.update({ saving: false, error: ctx.t("editor.missing") })
        return
      }

      if (finalState?.error) {
        ctx.update({ saving: false, error: finalState.error })
        return
      }

      if (finalState?.content?.type !== "text") {
        ctx.update({ saving: false, error: ctx.t("editor.binary") })
        return
      }

      const finalRaw = finalState.content.content
      const final = normalizeNewlines(finalRaw)

      if (final !== checked) {
        checkedRaw = finalRaw
        checked = final
        checkedMime = finalState.content.mimeType
        continue
      }

      lineEnding = draft.lineEnding ?? detectLineEnding(finalRaw)

      if (final === baseline && detectLineEnding(finalRaw) !== lineEnding) {
        lineEnding = detectLineEnding(finalRaw)
      }

      await ctx.write(applyLineEnding(text, lineEnding))
      break
    }

    const current = ctx.draft()

    if (current?.text === text) {
      ctx.update({
        saving: false,
        text: undefined,
        baseline: undefined,
        saved: text,
        lineEnding,
        error: undefined,
      })
    } else {
      // The user typed while the write was running: keep the newer draft.
      ctx.update({
        saving: false,
        baseline: text,
        saved: undefined,
        lineEnding,
        error: undefined,
      })
    }

    if (!ctx.stillHere()) {
      ctx.update({ saved: undefined })
      return
    }

    try {
      await ctx.sync({ force: true, silent: true })

      const afterRaw = textOf(ctx.file()?.content)
      const stale = afterRaw === undefined || normalizeNewlines(afterRaw) !== text

      ctx.update({ saved: undefined, refreshError: undefined, stale })
    } catch (error) {
      ctx.update({ saved: undefined, refreshError: messageOf(error), stale: false })
    }
  } catch (error) {
    ctx.update({ saving: false, error: messageOf(error) })
  }
}

export async function reloadFile(ctx: ReloadContext): Promise<void> {
  const draft = ctx.draft()
  const before = draft?.text
  const disk = textOf(ctx.file()?.content)

  if (draft?.saving) return

  if (before !== undefined && before !== (draft?.baseline ?? disk ?? "")) {
    const confirmed = await ctx.confirm({
      title: ctx.t("editor.discard.title"),
      description: ctx.t("editor.discard.description"),
      confirm: ctx.t("editor.discard.confirm"),
      danger: true,
    })

    if (!confirmed) return
  }

  ctx.update({ error: undefined, refreshError: undefined, stale: false })

  try {
    await ctx.sync({ force: true, silent: true })

    if (!ctx.stillHere()) return

    const current = ctx.draft()

    if (current?.text === before) {
      ctx.update({
        text: undefined,
        baseline: undefined,
        saved: undefined,
        lineEnding: undefined,
        encodingConfirmed: undefined,
        error: undefined,
        refreshError: undefined,
        stale: false,
      })
    }
  } catch (error) {
    ctx.update({ error: messageOf(error) })
  }
}
