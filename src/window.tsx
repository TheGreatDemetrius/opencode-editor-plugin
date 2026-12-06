import { createStore, produce } from "solid-js/store"
import {
  Command,
  MenuItem,
  Panel,
  type MountedSession,
  type PanelTab,
  type Plugin,
  type SessionScreen,
} from "@opencode/plugin/gui"
import type { definition } from "./definition"
import { draftKey, type Draft } from "./drafts"
import { applyLineEnding, detectLineEnding, fileName, normalizeNewlines, textOf } from "./file"
import { PanelView } from "./panel-view"
import { decodeFileTab, fileTabId, LAUNCHER } from "./tabs"

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

export const setup: Plugin.Setup<typeof definition> = (ctx) => {
  const [drafts, setDrafts] = createStore<Record<string, Draft>>({})
  const [active, setActive] = createStore<Record<string, string>>({})

  const update = (key: string, patch: Partial<Draft>) => {
    setDrafts(
      produce((state) => {
        state[key] = { ...state[key], ...patch }
      }),
    )
  }

  const save = async (session: MountedSession, screen: SessionScreen, tabId: string, path: string) => {
    const key = draftKey(session, tabId)
    const draft = drafts[key]

    if (draft?.saving || screen.file.absolute(path)) return

    if (!session.server.connected || !session.server.compatible) return
    if (draft?.text === undefined) return

    const initialState = screen.file.get(path)
    const rawDisk = textOf(initialState?.content)

    if (rawDisk === undefined) {
      update(key, { error: initialState?.error ?? ctx.t("editor.error") })
      return
    }

    const disk = normalizeNewlines(rawDisk)
    const text = draft.text
    const baseline = draft.baseline ?? draft.saved ?? disk

    if (text === baseline) {
      update(key, {
        text: undefined,
        baseline: undefined,
        saved: undefined,
        lineEnding: undefined,
      })
      return
    }

    const root = screen.file.root
    const sessionKey = session.key
    const stillHere = () =>
      ctx.screen.current() === screen &&
      ctx.sessions.current()?.key === sessionKey &&
      screen.file.root === root

    update(key, { saving: true, error: undefined })

    let lineEnding = draft.lineEnding ?? detectLineEnding(rawDisk)

    try {
      await screen.file.sync(path, { force: true, silent: true })

      if (!stillHere()) {
        update(key, { saving: false })
        return
      }

      const latestState = screen.file.get(path)

      if (latestState?.notFound) {
        update(key, { saving: false, error: ctx.t("editor.missing") })
        return
      }

      if (latestState?.error) {
        update(key, { saving: false, error: latestState.error })
        return
      }

      if (latestState?.content?.type !== "text") {
        update(key, { saving: false, error: ctx.t("editor.binary") })
        return
      }

      const latestRaw = latestState.content.content
      const latest = normalizeNewlines(latestRaw)
      lineEnding = draft.lineEnding ?? detectLineEnding(latestRaw)

      // A disk change that only switched line endings keeps the same text: adopt the new style.
      if (latest === baseline && detectLineEnding(latestRaw) !== lineEnding) {
        lineEnding = detectLineEnding(latestRaw)
      }

      if (latest !== baseline) {
        const choice = await ctx.dialogs.select<"overwrite" | "reload">({
          title: ctx.t("editor.conflict.title"),
          options: [
            {
              title: ctx.t("editor.conflict.overwrite"),
              description: ctx.t("editor.conflict.overwrite.description"),
              value: "overwrite",
            },
            {
              title: ctx.t("editor.conflict.reload"),
              description: ctx.t("editor.conflict.reload.description"),
              value: "reload",
            },
          ],
        })

        if (!stillHere()) {
          update(key, { saving: false })
          return
        }

        if (choice === undefined) {
          update(key, { saving: false })
          return
        }

        if (choice === "reload") {
          update(key, {
            saving: false,
            text: undefined,
            baseline: undefined,
            saved: undefined,
            lineEnding: undefined,
          })
          return
        }
      }

      const payload = applyLineEnding(text, lineEnding)

      // Read the controller from the live session: a restart replaces it under the same id.
      await session.server.client.experimental.file.write({
        location: { directory: root },
        path,
        payload: new TextEncoder().encode(payload),
      })

      const current = drafts[key]

      if (current?.text === text) {
        update(key, {
          saving: false,
          text: undefined,
          baseline: undefined,
          saved: text,
          lineEnding,
          error: undefined,
        })
      } else {
        // The user typed while the write was running: keep the newer draft.
        update(key, {
          saving: false,
          baseline: text,
          lineEnding,
          error: undefined,
        })
      }

      if (!stillHere()) return

      try {
        await screen.file.sync(path, { force: true, silent: true })

        if (drafts[key]?.saved === text) update(key, { saved: undefined })
      } catch {
        // Saved successfully; keep `saved` visible until a later reload.
      }
    } catch (error) {
      update(key, { saving: false, error: messageOf(error) })
    }
  }

  const reload = async (session: MountedSession, screen: SessionScreen, tabId: string, path: string) => {
    const key = draftKey(session, tabId)
    const draft = drafts[key]
    const before = draft?.text
    const disk = textOf(screen.file.get(path)?.content)

    if (draft?.saving) return

    if (before !== undefined && before !== (draft.baseline ?? disk ?? "")) {
      const confirmed = await ctx.dialogs.confirm({
        title: ctx.t("editor.discard.title"),
        description: ctx.t("editor.discard.description"),
        confirm: ctx.t("editor.discard.confirm"),
        danger: true,
      })

      if (!confirmed) return
    }

    const root = screen.file.root
    const sessionKey = session.key
    const stillHere = () =>
      ctx.screen.current() === screen &&
      ctx.sessions.current()?.key === sessionKey &&
      screen.file.root === root

    update(key, { error: undefined })

    try {
      await screen.file.sync(path, { force: true, silent: true })

      if (!stillHere()) return

      const current = drafts[key]

      if (current?.text === before) {
        update(key, {
          text: undefined,
          baseline: undefined,
          saved: undefined,
          lineEnding: undefined,
          error: undefined,
        })
      }
    } catch (error) {
      update(key, { error: messageOf(error) })
    }
  }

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
