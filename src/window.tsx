import { createEffect, Show } from "solid-js"
import { createStore, produce } from "solid-js/store"
import {
  Command,
  MenuItem,
  Panel,
  type ConfirmOptions,
  type IconName,
  type MountedSession,
  type PanelTab,
  type Plugin,
  type SelectOptions,
  type SessionScreen,
} from "@opencode/plugin/gui"
import type { definition } from "./definition"
import {
  activeKey,
  closedScopeKeys,
  draftKey,
  isDirtyDraft,
  planDraftEviction,
  staleDraftKeys,
  type Draft,
} from "./drafts"
import { fileName, isFileMissing, normalizeNewlines, textOf, workspacePath } from "./file"
import { reloadFile, saveFile } from "./operations"
import { PanelView } from "./panel-view"
import { createSaveQueue } from "./save-queue"
import { createTabCache, decodeFileTab, fileTabId, LAUNCHER } from "./tabs"
import { createWatchRegistry, watchKey } from "./watches"

/** One render serves the file list and every file tab, so switching files keeps the list and its query mounted. */
const GROUP = "editor"

export const setup: Plugin.Setup<typeof definition> = (ctx) => {
  const [drafts, setDrafts] = createStore<Record<string, Draft>>({})
  const [active, setActive] = createStore<Record<string, string>>({})
  const saveQueue = createSaveQueue()
  const watches = createWatchRegistry()
  let draftCapWarned = false

  const removeDrafts = (keys: readonly string[]) => {
    if (keys.length === 0) return

    setDrafts(
      produce((state) => {
        for (const key of keys) delete state[key]
      }),
    )
  }

  const enforceDraftCap = (protectedKey: string) => {
    const entries = Object.entries(drafts).map(([key, draft]) => ({ key, draft, protected: key === protectedKey }))
    const plan = planDraftEviction(entries)

    removeDrafts(plan.evict)

    if (plan.blocked && !draftCapWarned) {
      draftCapWarned = true
      ctx.toast.show({ title: ctx.t("editor.draftLimit") })
    }
  }

  const update = (key: string, patch: Partial<Draft>) => {
    setDrafts(
      produce((state) => {
        state[key] = { ...state[key], ...patch, updated: Date.now() }
      }),
    )

    enforceDraftCap(key)
  }

  // A closed session or a moved workspace no longer needs its clean drafts; dirty work stays.
  createEffect(() => {
    const sessions = ctx.sessions.list().map((session) => ({
      key: session.key,
      directory: session.location?.directory,
    }))
    const entries = Object.entries(drafts).map(([key, draft]) => ({ key, draft }))
    const closed = closedScopeKeys(Object.keys(active), sessions)

    removeDrafts(staleDraftKeys(entries, sessions))

    if (closed.length > 0) {
      setActive(
        produce((state) => {
          for (const key of closed) delete state[key]
        }),
      )
    }
  })

  const operationTarget = (
    session: MountedSession,
    screen: SessionScreen,
    tabId: string,
    path: string,
    root = screen.file.root,
  ) => {
    const key = draftKey(session, tabId)
    const sessionKey = session.key

    return {
      draft: () => drafts[key],
      update: (patch: Partial<Draft>) => update(key, patch),
      file: () => screen.file.get(path),
      sync: (options?: { force?: boolean; silent?: boolean }) => screen.file.sync(path, options),
      stillHere: () =>
        ctx.screen.current() === screen &&
        ctx.sessions.current()?.key === sessionKey &&
        screen.file.root === root,
      outside: () => screen.file.absolute(path),
      online: () => session.server.connected && session.server.compatible,
      select: <T,>(options: SelectOptions<T>) => ctx.dialogs.select(options),
      confirm: (options: ConfirmOptions) => ctx.dialogs.confirm(options),
      t: (key: string) => ctx.t(key),
    }
  }

  const save = (session: MountedSession, screen: SessionScreen, tabId: string, path: string) => {
    const root = screen.file.root
    const queueKey = `${session.key}\n${session.directory}\n${root}\n${path}`

    return saveQueue.run(queueKey, () =>
      saveFile({
        ...operationTarget(session, screen, tabId, path, root),
        // Read the controller from the live session: a restart replaces it under the same id.
        write: async (text) => {
          await session.server.client.experimental.file.write({
            location: { directory: root },
            path,
            payload: new TextEncoder().encode(text),
          })
        },
      }),
    )
  }

  const reload = (session: MountedSession, screen: SessionScreen, tabId: string, path: string) =>
    reloadFile(operationTarget(session, screen, tabId, path))

  // Retain one view of the file: the first view syncs and starts the server watch, the last release stops it.
  const retainWatch = (session: MountedSession, screen: SessionScreen, tabId: string, path: string) => {
    const key = draftKey(session, tabId)

    return watches.retain(watchKey(session.server.id, screen.file.root, path), key, {
      sync: async () => {
        const force = drafts[key]?.refreshPending === true

        await screen.file.sync(path, { force, silent: true })

        if (force && drafts[key]) update(key, { refreshPending: false })
      },
      unwatch: () => screen.file.unwatch(path),
    })
  }

  // A tab can close without its editor ever mounting, so drop every view the tab retained.
  const releaseWatch = (session: MountedSession, tabId: string) =>
    watches.releaseOwner(draftKey(session, tabId))

  // Focus refreshes content, but does not add a view; the editor that mounts for the tab retains it.
  const refreshWatch = (session: MountedSession, screen: SessionScreen, path: string) =>
    watches.refresh(watchKey(session.server.id, screen.file.root, path), () =>
      screen.file.sync(path, { silent: true }),
    )

  const openFile = (session: MountedSession, screen: SessionScreen, rawPath: string) => {
    const path = workspacePath(screen.file, rawPath)

    if (path === undefined) {
      ctx.toast.show({ variant: "error", title: ctx.t("editor.outside") })
      return
    }

    ctx.layout.open(`${ctx.id}:${fileTabId(path)}`, session, { tab: "preview" })
  }

  const openLauncher = () => {
    const session = ctx.sessions.current()

    if (!session) return

    // A transient launcher: the next preview replaces it, so the panel closes once its last file does. Narrow
    // screens store no launcher and switch to the panel's mobile file picker instead.
    if (ctx.layout.narrow()) {
      ctx.layout.open(`${ctx.id}:${LAUNCHER}`, session, { tab: "preview" })

      if (!ctx.layout.side.opened(session)) ctx.layout.side.toggle(session)

      return
    }

    ctx.layout.open(`${ctx.id}:${LAUNCHER}`, session, { tab: "select" })
  }

  // A preview tab is replaced by the next pick. The first edit keeps it, as an editor's dirty buffer would be.
  const pin = (session: MountedSession, tabId: string) => {
    ctx.layout.open(`${ctx.id}:${tabId}`, session)
  }

  const fileTabs = createTabCache<PanelTab>()

  // The pencil marks a tab as editable, and turns solid while the tab has unsaved changes; the padding keeps it off the
  // tab's text and edges.
  const tabPencil = (name: IconName = "pencil-line") => (
    <span aria-hidden="true" style={{ display: "inline-flex", "flex-shrink": 0, padding: "0 1px" }}>
      <ctx.ui.Icon name={name} size="normal" />
    </span>
  )

  const isDirty = (session: MountedSession, screen: SessionScreen, tabId: string, path: string) => {
    const draft = drafts[draftKey(session, tabId)]

    if (draft?.text === undefined) return false
    if (draft.baseline !== undefined || draft.saved !== undefined) {
      return draft.text !== (draft.baseline ?? draft.saved)
    }

    return draft.text !== normalizeNewlines(textOf(screen.file.get(path)?.content) ?? "")
  }

  const fileTab = (path: string, screen: SessionScreen, missing: boolean) => {
    const id = fileTabId(path)
    const existing = fileTabs.get(screen, id)

    if (existing && existing.missing === missing) return existing

    const created: PanelTab = {
      id,
      missing,
      get title() {
        return fileName(path)
      },
      label(state) {
        const current = ctx.screen.current() ?? screen
        const dirty = () => isDirty(state.session, current, id, path)

        return (
          <span style={{ display: "inline-flex", "align-items": "center", gap: "4px", "min-width": 0 }}>
            <Show when={dirty()} fallback={tabPencil()}>
              {tabPencil(ctx.icons.pencilFilled)}
            </Show>
            <span
              classList={{ italic: state.preview, "line-through": missing }}
              style={{ overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap" }}
            >
              {fileName(path)}
            </span>
          </span>
        )
      },
      file: path,
      group: GROUP,
      // A gone selection falls back to the first file tab, as the built-in file panel does.
      fallback: true,
      closable: "compact",
    }

    fileTabs.set(screen, id, created)

    return created
  }

  const launcherTab: PanelTab = {
    id: LAUNCHER,
    get title() {
      return ctx.t("launcher.title")
    },
    label() {
      return (
        <span style={{ display: "inline-flex", "align-items": "center", gap: "4px", "min-width": 0 }}>
          {tabPencil()}
          <span style={{ overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap" }}>
            {ctx.t("launcher.title")}
          </span>
        </span>
      )
    },
    group: GROUP,
    transient: true,
    draggable: false,
    closable: "compact",
  }

  ctx.add(Panel, {
    // `main` rather than the earlier `editor`: the host keeps a side width per panel, and the version that declared
    // `width: 640` left one under the old id, which would keep this panel from matching the panels that share the
    // conversation's width.
    id: "main",
    region: "side",
    // No `width`: the panel shares the side region's conversation width, so switching to it from another tab (such
    // as the built-in file view) does not resize the panel.
    mobile: {
      get title() {
        return ctx.t("panel.title")
      },
      order: 30,
      kind: "menu",
      icon: "pencil-line",
      // Keep the open file and the file picker's query while the user visits another view.
      cached: true,
    },
    list(input) {
      return input.open.flatMap((id) => {
        if (id === LAUNCHER) return [launcherTab]

        const path = decodeFileTab(id)

        if (path === undefined || input.screen.file.absolute(input.screen.file.resolve(path))) return []

        const missing = isFileMissing(input.screen.file.get(path), input.screen.file.missing(path))

        return [fileTab(path, input.screen, missing)]
      })
    },
    render: (props) => (
      <PanelView
        tab={() => props.tab}
        session={() => props.session}
        screen={props.screen}
        drafts={drafts}
        update={update}
        save={save}
        reload={reload}
        watch={retainWatch}
        openFile={openFile}
        pin={pin}
      />
    ),
    focus(input) {
      setActive(activeKey(input.session), input.tab.id)

      const path = decodeFileTab(input.tab.id)
      const file = path === undefined ? undefined : input.screen.file.resolve(path)

      if (file && !input.screen.file.absolute(file)) refreshWatch(input.session, input.screen, file)
    },
    close(input) {
      const path = decodeFileTab(input.tab.id)
      const file = path === undefined ? undefined : input.screen.file.resolve(path)
      const key = draftKey(input.session, input.tab.id)
      const draft = drafts[key]
      const dirty = file ? isDirty(input.session, input.screen, input.tab.id, file) : isDirtyDraft(draft)

      if (file && !input.screen.file.absolute(file) && dirty) {
        ctx.toast.show({ title: ctx.t("editor.draftKept") })
      }

      fileTabs.delete(input.screen, input.tab.id)

      if (draft && !dirty) removeDrafts([key])

      releaseWatch(input.session, input.tab.id)

      if (active[activeKey(input.session)] === input.tab.id) {
        setActive(
          produce((state) => {
            delete state[activeKey(input.session)]
          }),
        )
      }
    },
  })

  const saveTarget = () => {
    if (ctx.layout.narrow()) return undefined

    const session = ctx.sessions.current()

    if (!session) return undefined

    const tabId = active[activeKey(session)]

    if (!tabId || decodeFileTab(tabId) === undefined) return undefined
    if (ctx.layout.state(`${ctx.id}:${tabId}`, session) !== "visible") return undefined

    return { session, tabId }
  }

  ctx.add(Command, (): Command => ({
    id: "open",
    title: ctx.t("command.open"),
    description: ctx.t("command.open.description"),
    group: ctx.t("command.category"),
    bind: "mod+alt+e",
    enabled: !!ctx.sessions.current(),
    run: openLauncher,
  }))

  ctx.add(Command, (): Command => ({
    id: "save",
    title: ctx.t("command.save"),
    group: ctx.t("command.category"),
    bind: "mod+s",
    editable: true,
    scope: "[data-opencode-editor]",
    enabled: !!saveTarget(),
    run: () => {
      const target = saveTarget()
      const screen = ctx.screen.current()

      if (!target || !screen) return

      const path = decodeFileTab(target.tabId)

      if (path === undefined) return

      void save(target.session, screen, target.tabId, screen.file.resolve(path))
    },
  }))

  ctx.add(MenuItem, (): MenuItem => ({
    menu: "session.panel",
    id: "open",
    title: ctx.t("menu.open"),
    icon: "pencil-line",
    keybind: `${ctx.id}.open`,
    order: 15,
    run: openLauncher,
  }))
}
