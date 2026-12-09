import { createSignal, For, Index, onCleanup, Show } from "solid-js"
import { Dynamic } from "solid-js/web"
import { createKeyed, usePlugin, type MountedSession, type SessionScreen } from "@opencode/plugin/gui"
import { FileTree } from "@opencode/plugin/gui/file"
import { Changes } from "@opencode/plugin/gui/review"
import type { definition } from "./definition"
import { fileName, folderOf, formatBytes } from "./file"
import { moveHighlight, selectedHighlight } from "./launcher-nav"
import { LauncherTree } from "./launcher-tree"
import type { UnsavedDraft } from "./persistence"
import { createFileSearch, type SearchSnapshot } from "./search"

export interface LauncherProps {
  session: () => MountedSession
  screen: SessionScreen
  openFile: (session: MountedSession, screen: SessionScreen, path: string) => void
  /** The file the panel shows, highlighted in the tree and the result list. */
  active?: string
  /** Whether the search field takes focus when this launcher mounts; false while it sits beside an editor. */
  autofocus?: boolean
  /** Dirty drafts of this workspace, shown above the tree. */
  unsaved?: readonly UnsavedDraft[]
  /** Removes a draft from memory and storage. */
  onDiscard?: (path: string) => void
}

const hintStyle = { padding: "8px 10px", color: "var(--text-weak)", "font-size": "12px" }

const loadingStyle = {
  display: "flex",
  "align-items": "center",
  gap: "8px",
  ...hintStyle,
}

export function Launcher(props: LauncherProps) {
  const ctx = usePlugin<typeof definition>()
  // Use the app's own "Filter files" wording so the field matches the built-in file picker and follows the UI
  // language. The plugin key is the fallback if that app key ever moves. A missing key may come back as the key itself
  // (as the docs describe) or as undefined (as the current host does), so both fall through.
  const filterLabel = () => {
    const app = ctx.t("ui.sessionReviewV2.filterFiles")

    return app && app !== "ui.sessionReviewV2.filterFiles" ? app : ctx.t("launcher.filter")
  }
  const [state, setState] = createSignal<SearchSnapshot>({
    query: "",
    results: [],
    pending: false,
    resultsQuery: "",
  })
  const [requested, setRequested] = createSignal<string>()

  const search = createFileSearch({
    search: (query, signal) => props.screen.file.search(query, { kind: "file", limit: 200, signal }),
    update: setState,
  })

  // Branch on the live status: a provider that is still loading is not the same as one that is disabled.
  const fileTree = () => {
    const live = ctx.use(FileTree)()

    return live.status === "active" ? live.value : undefined
  }

  const changes = () => {
    const live = ctx.use(Changes)()

    return live.status === "active" ? live.value : undefined
  }

  const kinds = () => changes()?.kinds(props.session())

  // Change markers load while the launcher shows them, as they do in the built-in file panel.
  createKeyed(ctx.use(Changes), (service) => onCleanup(service.watch(props.screen, "files")))

  // Derive the highlight so a stale one falls back to the first result of an asynchronous answer.
  const highlighted = () => selectedHighlight(state().results, requested())
  const open = (path: string) => props.openFile(props.session(), props.screen, path)

  const setQuery = (value: string) => {
    setRequested(undefined)
    search.setQuery(value)
  }

  const onKeyDown = (event: KeyboardEvent) => {
    // An input method owns these keys while it composes text, Enter included.
    if (event.isComposing) return

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (state().results.length === 0) return

      // The caret would move in the input without this.
      event.preventDefault()
      setRequested(moveHighlight(state().results, highlighted(), event.key === "ArrowDown" ? 1 : -1))

      return
    }

    if (event.key === "Enter") {
      const path = selectedHighlight(state().results, requested())

      if (path) {
        event.preventDefault()
        open(path)

        return
      }

      // Enter before the results arrive opens the first one once that search settles.
      if (state().pending) {
        event.preventDefault()
        void search.choose().then((chosen) => {
          if (chosen) open(chosen)
        })
      }

      return
    }

    if (event.key === "Escape" && state().query) {
      event.preventDefault()
      setRequested(undefined)
      search.setQuery("")
    }
  }

  const emptyState = () => (
    <Show
      when={state().pending}
      fallback={<div style={hintStyle}>{state().query.trim() ? ctx.t("launcher.empty") : ctx.t("launcher.hint")}</div>}
    >
      <div style={loadingStyle}>
        <ctx.ui.Loader size="small" />
        {ctx.t("launcher.searching")}
      </div>
    </Show>
  )

  const fallbackResults = () => (
    <Show when={state().results.length > 0} fallback={emptyState()}>
      <For each={state().results}>
        {(path) => (
          <ctx.ui.Button
            variant={highlighted() === path ? "neutral" : "ghost"}
            size="small"
            class="w-full"
            onClick={() => open(path)}
          >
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
  )

  const unsavedRow = (entry: UnsavedDraft) => (
    <div style={{ display: "flex", "align-items": "center", gap: "2px", "min-width": 0 }}>
      <ctx.ui.Button variant="ghost" size="small" class="w-full" onClick={() => open(entry.path)}>
        <span style={{ display: "flex", "flex-direction": "column", width: "100%", "text-align": "left", "min-width": 0 }}>
          <span style={{ display: "flex", gap: "6px", "min-width": 0 }}>
            <span style={{ overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap" }}>
              {fileName(entry.path)}
            </span>
            <span style={{ color: "var(--text-weak)", "flex-shrink": 0 }}>{formatBytes(entry.size)}</span>
          </span>
          <span
            style={{
              color: "var(--text-weak)",
              "font-size": "11px",
              overflow: "hidden",
              "text-overflow": "ellipsis",
              "white-space": "nowrap",
            }}
          >
            {folderOf(entry.path)}
            {entry.updated > 0 ? ` · ${new Date(entry.updated).toLocaleString()}` : ""}
          </span>
        </span>
      </ctx.ui.Button>
      <Show when={props.onDiscard}>
        {(discard) => (
          <ctx.ui.Tooltip value={ctx.t("launcher.unsaved.discard")}>
            <ctx.ui.IconButton
              icon="outline-trash"
              label={ctx.t("launcher.unsaved.discard")}
              size="small"
              onClick={() => discard()(entry.path)}
            />
          </ctx.ui.Tooltip>
        )}
      </Show>
    </div>
  )

  const unsavedSection = () => {
    const open = () => (props.unsaved ?? []).filter((entry) => !entry.closed)
    const closed = () => (props.unsaved ?? []).filter((entry) => entry.closed)

    return (
      <Show when={(props.unsaved?.length ?? 0) > 0}>
        <div
          style={{
            "border-bottom": "1px solid var(--border-weak-base)",
            "padding-bottom": "4px",
            "margin-bottom": "4px",
          }}
        >
          <Show when={open().length > 0}>
            <div style={{ ...hintStyle, "font-weight": 530 }}>{ctx.t("launcher.unsaved")}</div>
            <Index each={open()}>{(entry) => unsavedRow(entry())}</Index>
          </Show>
          <Show when={closed().length > 0}>
            <div style={{ ...hintStyle, "font-weight": 530 }}>{ctx.t("launcher.unsaved.closed")}</div>
            <Index each={closed()}>{(entry) => unsavedRow(entry())}</Index>
          </Show>
        </div>
      </Show>
    )
  }

  onCleanup(() => search.dispose())

  return (
    <div style={{ display: "flex", "flex-direction": "column", height: "100%", "min-height": 0 }}>
      <div style={{ padding: "10px 6px 4px" }} onKeyDown={onKeyDown}>
        <ctx.ui.TextInput
          class="w-full"
          type="search"
          label={filterLabel()}
          placeholder={filterLabel()}
          value={state().query}
          onInput={setQuery}
          autofocus={props.autofocus ?? true}
        />
      </div>
      <div style={{ flex: 1, "min-height": 0, "overflow-y": "auto", padding: "4px 6px" }} data-scrollable="true">
        {unsavedSection()}
        <Show when={fileTree()} fallback={fallbackResults()}>
          {(tree) => (
            <Show
              when={state().query.trim()}
              fallback={
                <div style={{ display: "flex", "flex-direction": "column", height: "100%", "min-height": 0 }}>
                  <LauncherTree
                    tree={tree()}
                    session={props.session()}
                    screen={props.screen}
                    kinds={kinds()}
                    active={props.active}
                    onFileClick={open}
                  />
                </div>
              }
            >
              <Show when={state().results.length > 0} fallback={emptyState()}>
                <Dynamic
                  component={tree().List}
                  session={props.session()}
                  screen={props.screen}
                  files={state().results}
                  highlighted={highlighted()}
                  active={props.active}
                  kinds={kinds()}
                  onFileClick={open}
                />
              </Show>
            </Show>
          )}
        </Show>
      </div>
    </div>
  )
}
