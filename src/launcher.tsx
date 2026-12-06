import { createSignal, For, onCleanup, Show } from "solid-js"
import { usePlugin, type MountedSession, type SessionScreen } from "@opencode/plugin/gui"
import type { definition } from "./definition"
import { fileName, folderOf } from "./file"

export interface LauncherProps {
  session: () => MountedSession
  screen: SessionScreen
  openFile: (session: MountedSession, screen: SessionScreen, path: string) => void
}

export function Launcher(props: LauncherProps) {
  const ctx = usePlugin<typeof definition>()
  const [query, setQuery] = createSignal("")
  const [results, setResults] = createSignal<readonly string[]>([])
  let attempt = 0

  const search = (text: string) => {
    setQuery(text)

    const id = ++attempt
    const needle = text.trim()

    if (!needle) {
      setResults([])
      return
    }

    props.screen.file.search(needle, { kind: "file", limit: 50 }).then(
      (paths) => {
        if (id === attempt) setResults(paths)
      },
      () => {
        if (id === attempt) setResults([])
      },
    )
  }

  const open = (path: string) => props.openFile(props.session(), props.screen, path)

  onCleanup(() => {
    attempt++
  })

  return (
    <div style={{ display: "flex", "flex-direction": "column", height: "100%", "min-height": 0 }}>
      <div style={{ padding: "10px" }}>
        <ctx.ui.TextInput
          label={ctx.t("launcher.title")}
          placeholder={ctx.t("launcher.placeholder")}
          value={query()}
          onInput={search}
          onSubmit={() => {
            const first = results()[0]

            if (first) open(first)
          }}
          autofocus
        />
      </div>
      <div style={{ flex: 1, "min-height": 0, "overflow-y": "auto", padding: "4px 6px" }} data-scrollable="true">
        <Show
          when={results().length > 0}
          fallback={
            <div style={{ padding: "8px 10px", color: "var(--text-weak)", "font-size": "12px" }}>
              {query().trim() ? ctx.t("launcher.empty") : ctx.t("launcher.hint")}
            </div>
          }
        >
          <For each={results()}>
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
