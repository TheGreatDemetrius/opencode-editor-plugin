import { createEffect, createMemo, onCleanup, onMount, Show } from "solid-js"
import type { ParentProps } from "solid-js"
import { usePlugin, type MountedSession, type SessionScreen } from "@opencode/plugin/gui"
import type { definition } from "./definition"
import { draftKey, type Draft, type DraftErrorAction } from "./drafts"
import {
  detectIndent,
  detectLineEnding,
  formatSize,
  isFileMissing,
  normalizeNewlines,
  selectionOffsets,
  textOf,
  tooLargeToLoad,
  type LineSelection,
} from "./file"
import { isDirtyDraft } from "./drafts"
import type { StoredCursor } from "./persistence"
import { toolbarStyle } from "./styles"
import { offsetTop } from "./textarea"

export interface EditorProps {
  session: () => MountedSession
  screen: SessionScreen
  tabId: string
  path: string
  drafts: Record<string, Draft>
  update: (key: string, patch: Partial<Draft>) => void
  save: (session: MountedSession, screen: SessionScreen, tabId: string, path: string) => Promise<void>
  reload: (session: MountedSession, screen: SessionScreen, tabId: string, path: string) => Promise<void>
  /** Retains the file watch while this view is mounted, returning the release. */
  watch: (session: MountedSession, screen: SessionScreen, tabId: string, path: string) => () => void
  /** Makes the tab permanent when the user first edits it, so the next preview does not replace their work. */
  pin?: () => void
  /** Writes this tab's draft to storage now, rather than waiting for the debounce. */
  flush?: () => void
  /** Pulls a stored draft back into memory, e.g. after an evicted tab is reopened. */
  hydrate?: () => void
  /** The tab's last selection, kept in memory across remounts. */
  cursor?: () => StoredCursor | undefined
  setCursor?: (cursor: StoredCursor | undefined) => void
  /** Lines a link asked to show; cleared once they are on screen. */
  jump?: () => LineSelection | undefined
  clearJump?: () => void
  /** Shown in the toolbar on narrow screens, where the file picker lives in this view rather than a tab. */
  openAnother?: () => void
  /** Whether the panel's file list is open; omit it when the panel has no inner sidebar. */
  sidebarOpened?: boolean
  /** Opens or closes the panel's file list; omit it when the panel has no inner sidebar. */
  onToggleSidebar?: () => void
}

type Status = "loading" | "ready" | "missing" | "binary" | "error"

const isSaveShortcut = (event: KeyboardEvent) =>
  (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "s"

const alertStyle = {
  padding: "5px 10px",
  "font-size": "12px",
  color: "var(--text-weak)",
  "border-bottom": "1px solid var(--border-weak-base)",
} as const

/** One notice row above the textarea; the editor reports several kinds of failure this way. */
const Alert = (props: ParentProps) => (
  <div role="alert" style={alertStyle}>
    {props.children}
  </div>
)

export function Editor(props: EditorProps) {
  const ctx = usePlugin<typeof definition>()
  const key = createMemo(() => draftKey(props.session(), props.tabId))
  const state = () => props.screen.file.get(props.path)
  const draft = () => props.drafts[key()]
  const disk = createMemo(() => normalizeNewlines(textOf(state()?.content) ?? ""))
  const text = createMemo(() => draft()?.text ?? draft()?.saved ?? disk())
  const dirty = createMemo(() => isDirtyDraft(draft(), disk()))
  const prefs = () => ctx.stores.prefs.value
  const large = createMemo(() => tooLargeToLoad(state()?.content, draft()?.loadAnyway === true, prefs().largeFileLimit))
  const saving = () => draft()?.saving === true
  const reloading = () => draft()?.reloading === true
  const busy = () => saving() || reloading()
  const indent = createMemo(() => {
    const style = detectIndent(textOf(state()?.content) ?? "")

    return style === "\t" ? "\t" : " ".repeat(prefs().tabSize)
  })
  const outside = () => props.screen.file.absolute(props.path)
  const offline = () => {
    const server = props.session().server

    return !server.connected || !server.compatible
  }

  const status = createMemo<Status>(() => {
    if (isFileMissing(state(), props.screen.file.missing(props.path))) return "missing"

    const content = state()?.content

    if (content) return content.type === "text" ? "ready" : "binary"
    if (state()?.error) return "error"

    return "loading"
  })

  const loadError = createMemo(() => (status() === "ready" ? state()?.error : undefined))

  const changedOnDisk = createMemo(() => {
    const current = draft()

    if (current?.text === undefined || current.baseline === undefined || current.stale || large()) return false

    return disk() !== current.baseline
  })

  const message = () => {
    if (outside()) return ctx.t("editor.outside")
    if (status() === "missing") return ctx.t("editor.missing")
    if (status() === "binary") return ctx.t("editor.binary")
    if (status() === "error") {
      const error = state()?.error

      return error ? `${ctx.t("editor.loadFailed")} ${error}` : ctx.t("editor.loadFailed")
    }

    return ctx.t("editor.loading")
  }

  const errorLabel = (action: DraftErrorAction) => {
    if (action === "load") return ctx.t("editor.loadFailed")
    if (action === "reload") return ctx.t("editor.reloadFailed")

    return ctx.t("editor.saveFailed")
  }

  let pinned = false

  const ensurePinned = () => {
    if (pinned) return

    pinned = true
    props.pin?.()
  }

  const input = (value: string) => {
    const current = draft()
    const base = current?.baseline ?? current?.saved ?? disk()
    // While a save or reload runs, the baseline is about to change. Keep an edit that lands back on the old baseline as
    // text so the user's undo survives; the operation turns it into a draft against the written text when it finishes.
    const clean = value === base && !current?.saving && !current?.reloading
    const lineEnding = current?.lineEnding ?? detectLineEnding(textOf(state()?.content) ?? "")

    props.update(key(), {
      text: clean ? undefined : value,
      baseline: clean ? undefined : base,
      lineEnding: clean ? current?.lineEnding : lineEnding,
      // Once a new edit starts, the draft or disk wins over the just-saved snapshot.
      saved: clean ? current?.saved : undefined,
    })

    if (!clean) ensurePinned()
  }

  const saveNow = () => {
    void props.save(props.session(), props.screen, props.tabId, props.path)
  }

  const reloadNow = () => {
    props.setCursor?.(undefined)
    void props.reload(props.session(), props.screen, props.tabId, props.path)
  }

  let releaseWatch: (() => void) | undefined
  let element: HTMLTextAreaElement | undefined
  let scrollTimer: ReturnType<typeof setTimeout> | undefined

  const scrollKey = () => `${ctx.id}:editor:${props.tabId}`

  const rememberCursor = (target: HTMLTextAreaElement) => {
    props.setCursor?.({ start: target.selectionStart, end: target.selectionEnd })
  }

  // Scroll and selection return after a remount or a switch back to the tab; a reload clears the draft instead.
  const restoreView = () => {
    if (!element) return

    const scroll = ctx.layout.scroll.get(props.session(), scrollKey())
    const cursor = props.cursor?.()

    if (scroll) {
      element.scrollLeft = scroll.x
      element.scrollTop = scroll.y
    }

    if (cursor && cursor.start <= element.value.length) {
      element.selectionStart = cursor.start
      element.selectionEnd = Math.min(cursor.end, element.value.length)
    }

    applyJump()
  }

  // Selects the linked lines and scrolls them a third of the way down. The position is stored like any other, so a
  // later restore keeps it.
  const applyJump = () => {
    const selection = props.jump?.()

    // A hidden textarea has no width to wrap by; the request waits for the next restore.
    if (!selection || !element?.isConnected || element.clientWidth === 0) return

    const { start, end } = selectionOffsets(element.value, selection)

    element.focus({ preventScroll: true })
    element.setSelectionRange(start, end)
    element.scrollLeft = 0
    element.scrollTop = Math.max(0, offsetTop(element, start) - element.clientHeight / 3)
    rememberCursor(element)
    saveScroll()
    props.clearJump?.()
  }

  // A link can name lines in the file this editor already shows.
  createEffect(() => {
    if (props.jump?.()) requestAnimationFrame(applyJump)
  })

  const saveScroll = () => {
    scrollTimer = undefined

    if (!element) return

    ctx.layout.scroll.set(props.session(), scrollKey(), { x: element.scrollLeft, y: element.scrollTop })
  }

  const onScroll = () => {
    if (scrollTimer !== undefined) return

    scrollTimer = setTimeout(saveScroll, 100)
  }

  onMount(() => {
    props.hydrate?.()
    if (!outside()) releaseWatch = props.watch(props.session(), props.screen, props.tabId, props.path)
    if (dirty()) ensurePinned()

    requestAnimationFrame(restoreView)
  })

  onCleanup(() => {
    if (scrollTimer !== undefined) {
      clearTimeout(scrollTimer)
      saveScroll()
    }

    releaseWatch?.()
    releaseWatch = undefined
  })

  return (
    <div
      data-opencode-editor="true"
      style={{ display: "flex", "flex-direction": "column", height: "100%", "min-height": 0 }}
    >
      <div style={toolbarStyle}>
        <Show when={props.onToggleSidebar}>
          {(onToggleSidebar) => (
            <ctx.ui.Tooltip
              value={props.sidebarOpened ? ctx.t("editor.hideFiles") : ctx.t("editor.showFiles")}
            >
              <ctx.ui.IconButton
                icon="sidebar"
                label={props.sidebarOpened ? ctx.t("editor.hideFiles") : ctx.t("editor.showFiles")}
                pressed={props.sidebarOpened}
                size="large"
                onClick={() => onToggleSidebar()()}
              />
            </ctx.ui.Tooltip>
          )}
        </Show>
        <span
          title={props.path}
          style={{
            flex: 1,
            "min-width": 0,
            overflow: "hidden",
            "text-overflow": "ellipsis",
            "white-space": "nowrap",
            "font-family": "var(--font-family-mono)",
            "font-size": "13px",
            "font-weight": 530,
            "line-height": "18px",
            color: "var(--text-weak)",
          }}
        >
          {props.path}
        </span>
        <Show when={props.openAnother}>
          {(openAnother) => (
            <ctx.ui.Tooltip value={ctx.t("editor.openAnother")}>
              <ctx.ui.IconButton
                icon="magnifying-glass"
                label={ctx.t("editor.openAnother")}
                size="large"
                onClick={() => openAnother()()}
              />
            </ctx.ui.Tooltip>
          )}
        </Show>
        <ctx.ui.Tooltip value={ctx.t("editor.reload")}>
          <ctx.ui.IconButton
            icon="outline-rotate-clockwise"
            label={ctx.t("editor.reload")}
            size="large"
            disabled={busy() || status() === "loading" || offline()}
            onClick={reloadNow}
          />
        </ctx.ui.Tooltip>
        <ctx.ui.Tooltip value={ctx.t("editor.save")} keys={ctx.keybinds.keybind(`${ctx.id}.save`)}>
          <ctx.ui.IconButton
            icon="check"
            label={ctx.t("editor.save")}
            size="large"
            busy={saving()}
            disabled={!dirty() || busy() || status() !== "ready" || outside() || offline()}
            onClick={saveNow}
          />
        </ctx.ui.Tooltip>
      </div>
      <Show when={offline() && status() === "ready"}>
        <div style={{ padding: "5px 10px", "font-size": "12px", color: "var(--text-weak)" }}>
          {ctx.t("editor.offline")}
        </div>
      </Show>
      <Show when={loadError()}>
        {(error) => (
          <Alert>
            {ctx.t("editor.loadFailed")} {error()}
          </Alert>
        )}
      </Show>
      <Show when={changedOnDisk()}>
        <Alert>{ctx.t("editor.changedOnDisk")}</Alert>
      </Show>
      <Show when={draft()?.refreshError}>
        {(error) => (
          <Alert>
            {ctx.t("editor.refreshFailed")} {error()}
          </Alert>
        )}
      </Show>
      <Show when={draft()?.stale}>
        <Alert>{ctx.t("editor.changedAfterSave")}</Alert>
      </Show>
      <Show when={draft()?.error}>
        {(error) => (
          <Alert>
            {errorLabel(error().action)} {error().message}
          </Alert>
        )}
      </Show>
      <Show
        when={status() === "ready"}
        fallback={
          <div
            style={{
              display: "flex",
              "align-items": "center",
              gap: "8px",
              padding: "12px",
              "font-size": "13px",
              color: "var(--text-weak)",
            }}
          >
            <Show when={status() === "loading"}>
              <ctx.ui.Loader size="small" />
            </Show>
            {message()}
          </div>
        }
      >
        <Show
          when={!large()}
          fallback={
            <div
              style={{
                display: "flex",
                "flex-direction": "column",
                "align-items": "flex-start",
                gap: "10px",
                padding: "12px",
                "font-size": "13px",
                color: "var(--text-weak)",
              }}
            >
              <div>
                {ctx.t("editor.largeFile")} {formatSize(state()?.content)}
              </div>
              <ctx.ui.Button size="small" onClick={() => props.update(key(), { loadAnyway: true })}>
                {ctx.t("editor.largeFile.load")}
              </ctx.ui.Button>
            </div>
          }
        >
          <textarea
            ref={(target) => {
              element = target

              requestAnimationFrame(() => {
                // Take focus only when nothing else holds it: a session switch remounts this editor and must not
                // pull focus out of the composer or another control.
                if (target.isConnected && document.activeElement === document.body) target.focus({ preventScroll: true })
                restoreView()
              })
            }}
            value={text()}
            onInput={(event) => {
              input(event.currentTarget.value)
              rememberCursor(event.currentTarget)
            }}
            onScroll={onScroll}
            onSelect={(event) => rememberCursor(event.currentTarget)}
            onKeyUp={(event) => rememberCursor(event.currentTarget)}
            onBlur={(event) => {
              rememberCursor(event.currentTarget)
              props.flush?.()
            }}
            onKeyDown={(event) => {
              // Let the IME finish its composition; Escape and Tab belong to it, not to the editor.
              if (event.isComposing) return

              if (isSaveShortcut(event)) {
                // The registered `mod+s` command runs in the capture phase and calls preventDefault when it saves.
                // When it is disabled (no active file tab, a hidden tab, or the narrow layout) it leaves the event
                // untouched, so save from the editor instead of swallowing the shortcut.
                if (!event.defaultPrevented) saveNow()
                event.preventDefault()
                return
              }

              if (event.key === "Escape") {
                event.currentTarget.blur()
                return
              }

              if (event.key !== "Tab" || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return

              event.preventDefault()

              const element = event.currentTarget
              const start = element.selectionStart
              const end = element.selectionEnd
              const whitespace = indent()

              if (document.execCommand("insertText", false, whitespace)) return

              input(element.value.slice(0, start) + whitespace + element.value.slice(end))

              queueMicrotask(() => {
                const position = start + whitespace.length
                element.selectionStart = position
                element.selectionEnd = position
              })
            }}
            aria-label={ctx.t("editor.label")}
            spellcheck={false}
            autocomplete="off"
            wrap={prefs().wrap ? "soft" : "off"}
            style={{
              flex: 1,
              "min-height": 0,
              width: "100%",
              resize: "none",
              border: "none",
              outline: "none",
              background: "transparent",
              color: "inherit",
              padding: "12px",
              margin: 0,
              "font-family": "var(--font-family-mono)",
              "font-size": "13px",
              "font-weight": 440,
              "line-height": "20px",
              "tab-size": prefs().tabSize,
              // `wrap="off"` alone does not win over this inline style, so the white-space has to follow the pref too.
              "white-space": prefs().wrap ? "pre-wrap" : "pre",
              "overflow-wrap": prefs().wrap ? "anywhere" : "normal",
              overflow: "auto",
              "box-sizing": "border-box",
            }}
          />
        </Show>
      </Show>
    </div>
  )
}
