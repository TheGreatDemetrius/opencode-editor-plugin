import { createEffect, createMemo, Show } from "solid-js"
import { createStore, produce } from "solid-js/store"
import { usePanel, usePlugin, type MountedSession, type PanelTab, type SessionScreen } from "@opencode/plugin/gui"
import type { definition } from "./definition"
import { closedScopeKeys, draftKey, type Draft } from "./drafts"
import { workspacePath } from "./file"
import { Editor } from "./editor"
import { Launcher } from "./launcher"
import { resizeWidth, SPLIT_DEFAULT, SPLIT_MAIN, SPLIT_MAX, SPLIT_MIN } from "./split"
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

const toolbarStyle = {
  display: "flex",
  "align-items": "center",
  gap: "10px",
  padding: "10px 12px",
  "border-bottom": "1px solid var(--border-weak-base)",
  "flex-shrink": 0,
} as const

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
  const [mobilePaths, setMobilePaths] = createStore<Record<string, string | undefined>>({})
  const sessionScope = () => `${props.session().key}\n${props.session().directory}`
  const mobilePath = () => mobilePaths[sessionScope()]
  const setMobilePath = (path: string | undefined) => setMobilePaths(sessionScope(), path)

  // A closed session no longer needs its remembered mobile path.
  createEffect(() => {
    const sessions = ctx.sessions.list().map((session) => ({ key: session.key }))
    const closed = closedScopeKeys(Object.keys(mobilePaths), sessions)

    if (closed.length > 0) {
      setMobilePaths(
        produce((state) => {
          for (const key of closed) delete state[key]
        }),
      )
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
