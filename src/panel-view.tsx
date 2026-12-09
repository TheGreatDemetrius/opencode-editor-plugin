import { createEffect, createMemo, Show } from "solid-js"
import { usePanel, usePlugin, type MountedSession, type PanelTab, type SessionScreen } from "@opencode/plugin/gui"
import type { definition } from "./definition"
import { closedScopeKeys, draftKey, type Draft } from "./drafts"
import { workspacePath } from "./file"
import { Editor } from "./editor"
import { Launcher } from "./launcher"
import type { LineSelection } from "./file"
import type { StoredCursor, UnsavedDraft } from "./persistence"
import { resizeWidth, SPLIT_DEFAULT, SPLIT_MAIN, SPLIT_MAX, SPLIT_MIN } from "./split"
import { toolbarStyle } from "./styles"
import { decodeFileTab, fileTabId, LAUNCHER } from "./tabs"

export interface PanelViewProps {
  tab: () => PanelTab
  session: () => MountedSession
  screen: SessionScreen
  drafts: Record<string, Draft>
  update: (key: string, patch: Partial<Draft>) => void
  save: (session: MountedSession, screen: SessionScreen, tabId: string, path: string) => Promise<void>
  reload: (session: MountedSession, screen: SessionScreen, tabId: string, path: string) => Promise<void>
  watch: (session: MountedSession, screen: SessionScreen, tabId: string, path: string) => () => void
  openFile: (session: MountedSession, screen: SessionScreen, path: string) => void
  pin: (session: MountedSession, tabId: string) => void
  /** Writes the tab's draft now, for blur, Escape, and closing. */
  flush: (key: string) => void
  /** Merges this workspace's stored drafts back into memory. */
  hydrate: (session: MountedSession) => void
  cursor: (key: string) => StoredCursor | undefined
  setCursor: (key: string, cursor: StoredCursor | undefined) => void
  jump: (key: string) => LineSelection | undefined
  clearJump: (key: string) => void
  unsaved: () => UnsavedDraft[]
  discard: (path: string) => void
  restored: () => number
  onDiscardAll: () => void
  onDismissRestored: () => void
}

type Target =
  | { kind: "launcher"; key: string }
  | { kind: "unknown" }
  | { kind: "file"; key: string; tabId: string; path: string }

const sameTarget = (a: Target, b: Target) => {
  if (a.kind !== b.kind) return false
  if (a.kind === "launcher" && b.kind === "launcher") return a.key === b.key
  if (a.kind !== "file" || b.kind !== "file") return true

  return a.key === b.key && a.path === b.path
}

const placeholderStyle = {
  flex: 1,
  display: "flex",
  "flex-direction": "column",
  "align-items": "center",
  "justify-content": "center",
  gap: "8px",
  padding: "16px",
  "font-size": "13px",
  color: "var(--text-weak)",
  "text-align": "center",
} as const

const mainStyle = {
  flex: 1,
  "min-width": 0,
  "min-height": 0,
  display: "flex",
  "flex-direction": "column",
} as const

/** The splitter between the file list and the editor: drag it to resize, double-click for the default width. */
const splitterStyle = {
  width: "5px",
  "flex-shrink": 0,
  cursor: "col-resize",
  "touch-action": "none",
  "margin-inline": "-2px",
  "z-index": 1,
} as const

export function PanelView(props: PanelViewProps) {
  const ctx = usePlugin<typeof definition>()
  const panel = usePanel()
  const sessionScope = () => `${props.session().key}\n${props.session().directory}`
  const mobilePath = () => ctx.stores.prefs.value.mobilePaths?.[sessionScope()]
  const setMobilePath = (path: string | undefined) => {
    ctx.stores.prefs.update((draft) => {
      const paths = (draft.mobilePaths ??= {})

      if (path === undefined) delete paths[sessionScope()]
      else paths[sessionScope()] = path
    })
  }

  // A closed session no longer needs its remembered mobile path.
  createEffect(() => {
    const sessions = ctx.sessions.list().map((session) => ({ key: session.key }))
    const closed = closedScopeKeys(Object.keys(ctx.stores.prefs.value.mobilePaths ?? {}), sessions)

    if (closed.length > 0) {
      ctx.stores.prefs.update((draft) => {
        for (const key of closed) if (draft.mobilePaths) delete draft.mobilePaths[key]
      })
    }
  })

  const target = createMemo<Target>(
    () => {
      const id = props.tab().id
      const session = props.session()

      if (id === LAUNCHER) return { kind: "launcher", key: sessionScope() }

      const path = decodeFileTab(id)

      if (path === undefined) return { kind: "unknown" }

      return {
        kind: "file",
        key: draftKey(session, id),
        tabId: id,
        path: props.screen.file.resolve(path),
      }
    },
    { kind: "unknown" },
    { equals: sameTarget },
  )

  const activePath = () => {
    const value = target()

    return value.kind === "file" ? value.path : undefined
  }

  let row: HTMLDivElement | undefined
  let list: HTMLDivElement | undefined
  let drag: { startX: number; startWidth: number; max: number; rtl: boolean } | undefined

  // The editor keeps SPLIT_MAIN pixels of the panel, so a drag never squeezes it out of view.
  const widest = () => {
    const width = row?.clientWidth

    return width ? Math.max(SPLIT_MIN, Math.min(SPLIT_MAX, width - SPLIT_MAIN)) : SPLIT_MAX
  }

  const beginDrag = (event: PointerEvent & { currentTarget: HTMLDivElement }) => {
    if (event.button !== 0) return

    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag = {
      startX: event.clientX,
      // The visible width, not the stored one: a narrow panel caps the list below its stored width.
      startWidth: list?.clientWidth || panel.sidebar.width(),
      max: widest(),
      rtl: getComputedStyle(event.currentTarget).direction === "rtl",
    }
  }

  const dragTo = (event: PointerEvent) => {
    if (!drag) return

    panel.sidebar.resize(
      resizeWidth(
        drag.startWidth,
        event.clientX - drag.startX,
        panel.sidebar.side(),
        { min: SPLIT_MIN, max: drag.max },
        drag.rtl,
      ),
    )
  }

  const endDrag = (event: PointerEvent & { currentTarget: HTMLDivElement }) => {
    if (!drag) return

    drag = undefined

    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  const sidebar = () => (
    <div
      ref={(element) => {
        list = element
      }}
      style={{
        width: `${panel.sidebar.width()}px`,
        // Leave the editor its room even when the region is dragged narrow.
        "max-width": `calc(100% - ${SPLIT_MAIN}px)`,
        "flex-shrink": 0,
        "min-width": 0,
        display: "flex",
        "flex-direction": "column",
        ...(panel.sidebar.side() === "start"
          ? { "border-inline-end": "1px solid var(--border-weak-base)" }
          : { "border-inline-start": "1px solid var(--border-weak-base)" }),
      }}
    >
      <Launcher
        session={() => props.session()}
        screen={props.screen}
        openFile={props.openFile}
        active={activePath()}
        autofocus={target().kind === "launcher"}
        unsaved={props.unsaved()}
        onDiscard={props.discard}
      />
    </div>
  )

  const toggleSidebar = () => (
    <ctx.ui.Tooltip value={panel.sidebar.opened() ? ctx.t("editor.hideFiles") : ctx.t("editor.showFiles")}>
      <ctx.ui.IconButton
        icon="sidebar"
        label={panel.sidebar.opened() ? ctx.t("editor.hideFiles") : ctx.t("editor.showFiles")}
        pressed={panel.sidebar.opened()}
        size="large"
        onClick={() => panel.sidebar.toggle()}
      />
    </ctx.ui.Tooltip>
  )

  const showDrafts = () => {
    setMobilePath(undefined)

    if (panel.placement() !== "mobile") {
      ctx.layout.open(`${ctx.id}:${LAUNCHER}`, props.session(), { tab: "select" })
    }
  }

  const restoredBanner = () => (
    <Show when={props.restored() > 0}>
      <div
        role="status"
        style={{
          display: "flex",
          "align-items": "center",
          gap: "8px",
          padding: "6px 10px",
          "font-size": "12px",
          color: "var(--text-weak)",
          "border-bottom": "1px solid var(--border-weak-base)",
          "flex-shrink": 0,
        }}
      >
        <span style={{ flex: 1, "min-width": 0 }}>
          {ctx.t("editor.restored", { count: props.restored() })}
        </span>
        <ctx.ui.Button size="small" variant="ghost" onClick={showDrafts}>
          {ctx.t("editor.restored.show")}
        </ctx.ui.Button>
        <ctx.ui.Button size="small" variant="ghost" onClick={props.onDiscardAll}>
          {ctx.t("editor.restored.discard")}
        </ctx.ui.Button>
        <ctx.ui.IconButton
          icon="close"
          label={ctx.t("editor.restored.dismiss")}
          size="small"
          onClick={props.onDismissRestored}
        />
      </div>
    </Show>
  )

  const emptyView = () => (
    <div
      data-opencode-editor="true"
      style={{ display: "flex", "flex-direction": "column", height: "100%", "min-height": 0 }}
    >
      <div style={toolbarStyle}>
        {toggleSidebar()}
        <span style={{ flex: 1, "min-width": 0, "font-size": "13px", "font-weight": 500, color: "var(--text-weak)" }}>
          {ctx.t("panel.title")}
        </span>
      </div>
      <div style={placeholderStyle}>
        <ctx.ui.Icon name="folder" size="large" />
        <span>{ctx.t("editor.selectFile")}</span>
      </div>
    </div>
  )

  const content = () => (
    <Show when={target()} keyed>
      {(value) =>
        value.kind === "file" ? (
          <Editor
            session={() => props.session()}
            screen={props.screen}
            tabId={value.tabId}
            path={value.path}
            drafts={props.drafts}
            update={props.update}
            save={props.save}
            reload={props.reload}
            watch={props.watch}
            pin={() => props.pin(props.session(), value.tabId)}
            flush={() => props.flush(value.key)}
            hydrate={() => props.hydrate(props.session())}
            cursor={() => props.cursor(value.key)}
            setCursor={(cursor) => props.setCursor(value.key, cursor)}
            jump={() => props.jump(value.key)}
            clearJump={() => props.clearJump(value.key)}
            sidebarOpened={panel.sidebar.opened()}
            onToggleSidebar={() => panel.sidebar.toggle()}
          />
        ) : value.kind === "launcher" ? (
          emptyView()
        ) : (
          <div style={{ padding: "12px", "font-size": "13px", color: "var(--text-weak)" }}>
            {ctx.t("editor.unknownTab")}
          </div>
        )
      }
    </Show>
  )

  const wideView = () => (
    <div
      ref={(element) => {
        row = element
      }}
      style={{
        display: "flex",
        height: "100%",
        "min-height": 0,
        "flex-direction": panel.sidebar.side() === "end" ? "row-reverse" : "row",
      }}
    >
      <Show when={panel.sidebar.opened()}>
        {sidebar()}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={ctx.t("editor.resizeFiles")}
          style={splitterStyle}
          onPointerDown={beginDrag}
          onPointerMove={dragTo}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={() => {
            drag = undefined
          }}
          onDblClick={() => panel.sidebar.resize(SPLIT_DEFAULT)}
        />
      </Show>
      <div style={mainStyle}>{content()}</div>
    </div>
  )

  return (
    <div style={{ display: "flex", "flex-direction": "column", height: "100%", "min-height": 0 }}>
      {restoredBanner()}
      <Show
        when={panel.placement() === "mobile"}
        fallback={wideView()}
      >
        <Show when={sessionScope()} keyed>
          {(_scope) => (
            <Show
              when={mobilePath()}
              keyed
              fallback={
                <Launcher
                  session={() => props.session()}
                  screen={props.screen}
                  openFile={(_session, screen, rawPath) => {
                    const path = workspacePath(screen.file, rawPath)

                    if (path === undefined) {
                      ctx.toast.show({ variant: "error", title: ctx.t("editor.outside") })
                      return
                    }

                    setMobilePath(path)
                  }}
                  unsaved={props.unsaved()}
                  onDiscard={props.discard}
                />
              }
            >
              {(path) => (
                <Editor
                  session={() => props.session()}
                  screen={props.screen}
                  tabId={fileTabId(path)}
                  path={path}
                  drafts={props.drafts}
                  update={props.update}
                  save={props.save}
                  reload={props.reload}
                  watch={props.watch}
                  flush={() => props.flush(draftKey(props.session(), fileTabId(path)))}
                  hydrate={() => props.hydrate(props.session())}
                  cursor={() => props.cursor(draftKey(props.session(), fileTabId(path)))}
                  setCursor={(cursor) => props.setCursor(draftKey(props.session(), fileTabId(path)), cursor)}
                  jump={() => props.jump(draftKey(props.session(), fileTabId(path)))}
                  clearJump={() => props.clearJump(draftKey(props.session(), fileTabId(path)))}
                  openAnother={() => setMobilePath(undefined)}
                />
              )}
            </Show>
          )}
        </Show>
      </Show>
    </div>
  )
}
