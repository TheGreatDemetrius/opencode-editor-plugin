import { createMemo, createSignal, Show } from "solid-js"
import { usePanel, usePlugin, type MountedSession, type PanelTab, type SessionScreen } from "@opencode/plugin/gui"
import type { definition } from "./definition"
import type { Draft } from "./drafts"
import { Editor } from "./editor"
import { Launcher } from "./launcher"
import { decodeFileTab, fileTabId, LAUNCHER } from "./tabs"

export interface PanelViewProps {
  tab: () => PanelTab
  session: () => MountedSession
  screen: SessionScreen
  drafts: Record<string, Draft>
  update: (key: string, patch: Partial<Draft>) => void
  save: (session: MountedSession, screen: SessionScreen, tabId: string, path: string) => Promise<void>
  reload: (session: MountedSession, screen: SessionScreen, tabId: string, path: string) => Promise<void>
  openFile: (session: MountedSession, screen: SessionScreen, path: string) => void
  pin: (session: MountedSession, tabId: string) => void
}

type Target =
  | { kind: "launcher" }
  | { kind: "unknown" }
  | { kind: "file"; key: string; tabId: string; path: string }

const sameTarget = (a: Target, b: Target) => {
  if (a.kind !== b.kind) return false
  if (a.kind !== "file" || b.kind !== "file") return true

  return a.key === b.key && a.path === b.path
}

export function PanelView(props: PanelViewProps) {
  const ctx = usePlugin<typeof definition>()
  const panel = usePanel()
  const [mobilePath, setMobilePath] = createSignal<string>()

  const target = createMemo<Target>(
    () => {
      const id = props.tab().id

      if (id === LAUNCHER) return { kind: "launcher" }

      const path = decodeFileTab(id)

      if (path === undefined) return { kind: "unknown" }

      const session = props.session()

      return {
        kind: "file",
        key: `${session.key}\n${session.directory}\n${id}`,
        tabId: id,
        path: props.screen.file.resolve(path),
      }
    },
    { kind: "unknown" },
    { equals: sameTarget },
  )

  return (
    <div style={{ display: "flex", "flex-direction": "column", height: "100%", "min-height": 0 }}>
      <Show
        when={panel.placement() === "mobile"}
        fallback={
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
                  pin={() => props.pin(props.session(), value.tabId)}
                />
              ) : value.kind === "launcher" ? (
                <Launcher session={() => props.session()} screen={props.screen} openFile={props.openFile} />
              ) : (
                <div style={{ padding: "12px", "font-size": "13px", color: "var(--text-weak)" }}>
                  {ctx.t("editor.missing")}
                </div>
              )
            }
          </Show>
        }
      >
        <Show
          when={mobilePath()}
          keyed
          fallback={
            <Launcher
              session={() => props.session()}
              screen={props.screen}
              openFile={(_session, screen, path) => setMobilePath(screen.file.resolve(path))}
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
              openAnother={() => setMobilePath(undefined)}
            />
          )}
        </Show>
      </Show>
    </div>
  )
}
