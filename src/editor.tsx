import { createMemo, onMount, Show } from "solid-js"
import { usePlugin, type MountedSession, type SessionScreen } from "@opencode/plugin/gui"
import type { definition } from "./definition"
import { draftKey, type Draft } from "./drafts"
import { textOf } from "./file"

export interface EditorProps {
  session: () => MountedSession
  screen: SessionScreen
  tabId: string
  path: string
  drafts: Record<string, Draft>
  update: (key: string, patch: Partial<Draft>) => void
  save: (session: MountedSession, screen: SessionScreen, tabId: string, path: string) => Promise<void>
  reload: (session: MountedSession, screen: SessionScreen, tabId: string, path: string) => Promise<void>
  /** Makes the tab permanent when the user first edits it, so the next preview does not replace their work. */
  pin?: () => void
  /** Shown in the toolbar on narrow screens, where the file picker lives in this view rather than a tab. */
  openAnother?: () => void
}

type Status = "loading" | "ready" | "missing" | "binary" | "error"

export function Editor(props: EditorProps) {
  const ctx = usePlugin<typeof definition>()
  const key = createMemo(() => draftKey(props.session(), props.tabId))
  const state = () => props.screen.file.get(props.path)
  const draft = () => props.drafts[key()]
  const disk = () => textOf(state()?.content)
  const text = () => draft()?.text ?? disk() ?? ""
  const baseline = () => draft()?.baseline ?? disk() ?? ""
  const dirty = () => draft()?.text !== undefined && draft()?.text !== baseline()
  const saving = () => draft()?.saving === true
  const outside = () => props.screen.file.absolute(props.path)
  const offline = () => {
    const server = props.session().server

    return !server.connected || !server.compatible
  }

  const status = createMemo<Status>(() => {
    const content = state()?.content

    if (content) return content.type === "text" ? "ready" : "binary"
    if (state()?.notFound || props.screen.file.missing(props.path)) return "missing"
    if (state()?.error) return "error"

    return "loading"
  })

  const message = () => {
    if (outside()) return ctx.t("editor.outside")
    if (status() === "missing") return ctx.t("editor.missing")
    if (status() === "binary") return ctx.t("editor.binary")
    if (status() === "error") return state()?.error ?? ctx.t("editor.error")

    return ctx.t("editor.loading")
  }

  const input = (value: string) => {
    const current = draft()

    // The first edit keeps the tab: a preview tab is otherwise replaced by the next file the user picks.
    if (current?.text === undefined) props.pin?.()

    props.update(key(), { text: value, baseline: current?.baseline ?? disk() ?? "" })
  }

  const saveNow = () => {
    void props.save(props.session(), props.screen, props.tabId, props.path)
  }

  const reloadNow = () => {
    void props.reload(props.session(), props.screen, props.tabId, props.path)
  }

  onMount(() => {
    if (!outside()) void props.screen.file.sync(props.path, { silent: true })
  })

  return (
    <div
      data-opencode-editor="true"
      style={{ display: "flex", "flex-direction": "column", height: "100%", "min-height": 0 }}
    >
      <div
        style={{
          display: "flex",
          "align-items": "center",
          gap: "8px",
          padding: "5px 10px",
          "border-bottom": "1px solid var(--border-weak-base)",
          "flex-shrink": 0,
        }}
      >
        <span
          title={props.path}
          style={{
            flex: 1,
            "min-width": 0,
            overflow: "hidden",
            "text-overflow": "ellipsis",
            "white-space": "nowrap",
            "font-family": "var(--font-family-mono)",
            "font-size": "12px",
            "line-height": "16px",
            color: "var(--text-weak)",
          }}
        >
          {props.path}
        </span>
        <Show when={dirty()}>
          <span style={{ "font-size": "11px", color: "var(--text-weak)", "white-space": "nowrap" }}>
            {ctx.t("editor.unsaved")}
          </span>
        </Show>
        <Show when={props.openAnother}>
          {(openAnother) => (
            <ctx.ui.IconButton
              icon="magnifying-glass"
              label={ctx.t("editor.openAnother")}
              size="small"
              onClick={() => openAnother()()}
            />
          )}
        </Show>
        <ctx.ui.IconButton
          icon="outline-rotate-clockwise"
          label={ctx.t("editor.reload")}
          size="small"
          disabled={saving() || status() === "loading"}
          onClick={reloadNow}
        />
        <ctx.ui.Button
          size="small"
          busy={saving()}
          disabled={!dirty() || saving() || status() !== "ready" || outside() || offline()}
          onClick={saveNow}
        >
          {ctx.t("editor.save")}
        </ctx.ui.Button>
      </div>
      <Show when={offline() && status() === "ready"}>
        <div style={{ padding: "5px 10px", "font-size": "12px", color: "var(--text-weak)" }}>
          {ctx.t("editor.offline")}
        </div>
      </Show>
      <Show when={draft()?.error}>
        {(error) => (
          <div
            role="alert"
            style={{
              padding: "5px 10px",
              "font-size": "12px",
              color: "var(--text-weak)",
              "border-bottom": "1px solid var(--border-weak-base)",
            }}
          >
            {ctx.t("editor.saveFailed")} {error()}
          </div>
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
        <textarea
          ref={(element) => {
            requestAnimationFrame(() => {
              // Take focus only when nothing else holds it: a session switch remounts this editor and must not
              // pull focus out of the composer or another control.
              if (element.isConnected && document.activeElement === document.body) element.focus({ preventScroll: true })
            })
          }}
          value={text()}
          onInput={(event) => input(event.currentTarget.value)}
          onKeyDown={(event) => {
            // The command is disabled on narrow screens, where the editor lives in the panel's mobile view.
            if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "s") {
              event.preventDefault()
              saveNow()
              return
            }

            if (event.key !== "Tab" || event.shiftKey) return

            event.preventDefault()

            const element = event.currentTarget
            const start = element.selectionStart
            const end = element.selectionEnd

            input(element.value.slice(0, start) + "  " + element.value.slice(end))

            queueMicrotask(() => {
              element.selectionStart = start + 2
              element.selectionEnd = start + 2
            })
          }}
          aria-label={ctx.t("editor.label")}
          spellcheck={false}
          autocomplete="off"
          wrap="off"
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
            "tab-size": 2,
            "white-space": "pre",
            overflow: "auto",
            "box-sizing": "border-box",
          }}
        />
      </Show>
    </div>
  )
}
