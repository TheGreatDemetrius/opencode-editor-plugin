import { createStore, produce } from "solid-js/store"
import {
  Command,
  MenuItem,
  Panel,
  type ConfirmOptions,
  type MountedSession,
  type PanelTab,
  type Plugin,
  type SelectOptions,
  type SessionScreen,
} from "@opencode/plugin/gui"
import type { definition } from "./definition"
import { draftKey, type Draft } from "./drafts"
import { fileName } from "./file"
import { reloadFile, saveFile } from "./operations"
import { PanelView } from "./panel-view"
import { createSaveQueue } from "./save-queue"
import { decodeFileTab, fileTabId, LAUNCHER } from "./tabs"

export const setup: Plugin.Setup<typeof definition> = (ctx) => {
  const [drafts, setDrafts] = createStore<Record<string, Draft>>({})
  const [active, setActive] = createStore<Record<string, string>>({})
  const saveQueue = createSaveQueue()

  const update = (key: string, patch: Partial<Draft>) => {
    setDrafts(
      produce((state) => {
        state[key] = { ...state[key], ...patch }
      }),
    )
  }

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

  const openFile = (session: MountedSession, screen: SessionScreen, rawPath: string) => {
    const path = screen.file.resolve(rawPath)

    if (screen.file.absolute(path)) {
      ctx.toast.show({ variant: "error", title: ctx.t("editor.outside") })
      return
    }

    ctx.layout.open(`${ctx.id}:${fileTabId(path)}`, session, { tab: "preview" })
  }

  const openLauncher = () => {
    const session = ctx.sessions.current()

    if (session) ctx.layout.open(`${ctx.id}:${LAUNCHER}`, session, { tab: "preview" })
  }

  // A preview tab is replaced by the next pick. The first edit keeps it, as an editor's dirty buffer would be.
  const pin = (session: MountedSession, tabId: string) => {
    ctx.layout.open(`${ctx.id}:${tabId}`, session)
  }

  const fileTabs = new Map<string, PanelTab>()

  const fileTab = (path: string) => {
    const id = fileTabId(path)
    const existing = fileTabs.get(id)

    if (existing) return existing

    const created: PanelTab = {
      id,
      get title() {
        return fileName(path)
      },
      file: path,
      closable: "compact",
    }

    fileTabs.set(id, created)

    return created
  }

  const launcherTab: PanelTab = {
    id: LAUNCHER,
    get title() {
      return ctx.t("launcher.title")
    },
    transient: true,
    closable: "compact",
  }

  ctx.add(Panel, {
    id: "editor",
    region: "side",
    width: 640,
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

        return [fileTab(path)]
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
        openFile={openFile}
        pin={pin}
      />
    ),
    focus(input) {
      setActive(input.session.key, input.tab.id)

      const path = decodeFileTab(input.tab.id)
      const file = path === undefined ? undefined : input.screen.file.resolve(path)

      if (file && !input.screen.file.absolute(file)) void input.screen.file.sync(file, { silent: true })
    },
    close(input) {
      const path = decodeFileTab(input.tab.id)
      const file = path === undefined ? undefined : input.screen.file.resolve(path)

      if (file && !input.screen.file.absolute(file)) input.screen.file.unwatch(file)

      if (active[input.session.key] === input.tab.id) {
        setActive(
          produce((state) => {
            delete state[input.session.key]
          }),
        )
      }
    },
  })

  const saveTarget = () => {
    if (ctx.layout.narrow()) return undefined

    const session = ctx.sessions.current()

    if (!session) return undefined

    const tabId = active[session.key]

    if (!tabId || decodeFileTab(tabId) === undefined) return undefined
    if (ctx.layout.state(`${ctx.id}:${tabId}`, session) !== "visible") return undefined

    return { session, tabId }
  }

  ctx.add(Command, (): Command => ({
    id: "open",
    title: ctx.t("command.open"),
    description: ctx.t("command.open.description"),
    group: ctx.t("command.category"),
    bind: "mod+shift+e",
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
