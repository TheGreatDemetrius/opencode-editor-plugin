import { createSignal, For, onCleanup, Show } from "solid-js"
import { usePlugin, type MountedSession, type SessionScreen } from "@opencode/plugin/gui"
import type { definition } from "./definition"
import { fileName, folderOf } from "./file"
import { createFileSearch, type SearchSnapshot } from "./search"

export interface LauncherProps {
  session: () => MountedSession
  screen: SessionScreen
  openFile: (session: MountedSession, screen: SessionScreen, path: string) => void
}

export function Launcher(props: LauncherProps) {
  const ctx = usePlugin<typeof definition>()
  const [state, setState] = createSignal<SearchSnapshot>({
    query: "",
    results: [],
    pending: false,
    resultsQuery: "",
  })

  const search = createFileSearch({
    search: (query, signal) => props.screen.file.search(query, { kind: "file", limit: 50, signal }),
    update: setState,
  })

  const open = (path: string) => props.openFile(props.session(), props.screen, path)

  const openFirst = async () => {
    const path = await search.choose()

    if (path) open(path)
  }

  onCleanup(() => search.dispose())

  return (
    <div style={{ display: "flex", "flex-direction": "column", height: "100%", "min-height": 0 }}>
      <div style={{ padding: "10px" }}>
        <ctx.ui.TextInput
          label={ctx.t("launcher.title")}
          placeholder={ctx.t("launcher.placeholder")}
          value={state().query}
          onInput={search.setQuery}
          onSubmit={() => void openFirst()}
          autofocus
        />
      </div>
      <div style={{ flex: 1, "min-height": 0, "overflow-y": "auto", padding: "4px 6px" }} data-scrollable="true">
        <Show
          when={state().results.length > 0}
          fallback={
            <Show
              when={state().pending}
              fallback={
                <div style={{ padding: "8px 10px", color: "var(--text-weak)", "font-size": "12px" }}>
                  {state().query.trim() ? ctx.t("launcher.empty") : ctx.t("launcher.hint")}
                </div>
              }
            >
              <div
                style={{
                  display: "flex",
                  "align-items": "center",
                  gap: "8px",
                  padding: "8px 10px",
                  color: "var(--text-weak)",
                  "font-size": "12px",
                }}
              >
                <ctx.ui.Loader size="small" />
                {ctx.t("launcher.searching")}
              </div>
            </Show>
          }
        >
          <For each={state().results}>
            {(path) => (
              <ctx.ui.Button variant="ghost" size="small" class="w-full" onClick={() => open(path)}>
                <span style={{ display: "flex", width: "100%", gap: "8px", "text-align": "left", "min-width": 0 }}>
                  <span style={{ overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap" }}>
                    {fileName(path)}
                  </span>
                  <span
                    style={{
                      color: "var(--text-weak)",
                      overflow: "hidden",
                      "text-overflow": "ellipsis",
                      "white-space": "nowrap",
                      "min-width": 0,
                    }}
                  >
                    {folderOf(path)}
                  </span>
                </span>
              </ctx.ui.Button>
            )}
          </For>
        </Show>
      </div>
    </div>
  )
}
