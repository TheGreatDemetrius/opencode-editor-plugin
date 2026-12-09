import { createEffect, onCleanup, Show, untrack } from "solid-js"
import { createStore, produce } from "solid-js/store"
import {
  Command,
  LinkHandler,
  MenuItem,
  Panel,
  type ConfirmOptions,
  type IconName,
  type Link,
  type MountedSession,
  type PanelTab,
  type Persisted,
  type Plugin,
  type SelectOptions,
  type SessionScreen,
} from "@opencode/plugin/gui"
import type { definition } from "./definition"
import {
  activeKey,
  closedScopeKeys,
  discardableDraftKeys,
  draftKey,
  isBusyDraft,
  isDirtyDraft,
  planDraftEviction,
  splitDraftKey,
  staleDraftKeys,
  type Draft,
} from "./drafts"
import {
  collectUnsaved,
  pathKey,
  planScopeFlush,
  planScopeHydration,
  scopeKey,
  serverOfSessionKey,
  writeScopeDrafts,
} from "./draft-scope"
import {
  fileName,
  isFileMissing,
  normalizeNewlines,
  textOf,
  workspacePath,
  type LineSelection,
} from "./file"
import { reloadFile, saveFile } from "./operations"
import { linkExists, linkFile, linkTarget } from "./links"
import { PanelView } from "./panel-view"
import {
  DraftsStoreSchema,
  EMPTY_DRAFTS,
  PERSIST_DEBOUNCE,
  decodeDrafts,
  deleteStoredDrafts,
  isKnownDrafts,
  type ClearedPath,
  type Drafts,
  type StoredCursor,
  type UnsavedDraft,
} from "./persistence"
import { createSaveQueue, saveQueueKey } from "./save-queue"
import { createTabCache, decodeFileTab, fileTabId, LAUNCHER } from "./tabs"
import { createWatchRegistry, watchKey } from "./watches"

/** One render serves the file list and every file tab, so switching files keeps the list and its query mounted. */
const GROUP = "editor"

/** One workspace's durable draft store, opened once per server and directory. */
interface PersistScope {
  server: string
  directory: string
  store: Persisted<typeof DraftsStoreSchema.Type>
  timer?: ReturnType<typeof setTimeout>
  /** The JSON last written, so transient draft updates do not rewrite the same value. */
  last?: string
}

/** A session from the list: its directory lives under `location` until it is mounted. */
type PersistSession = Pick<MountedSession, "key" | "server"> & {
  readonly directory?: string
  readonly location?: MountedSession["location"]
}

const sessionDirectory = (session: PersistSession) => session.directory ?? session.location?.directory

export const setup: Plugin.Setup<typeof definition> = (ctx) => {
  const [drafts, setDrafts] = createStore<Record<string, Draft>>({})
  const [active, setActive] = createStore<Record<string, string>>({})
  // One restore count per workspace: the banner shows the drafts that came back after this run started.
  const [restoredByScope, setRestoredByScope] = createStore<Record<string, number>>({})
  const restoredScopes = new Set<string>()
  const cursors = new Map<string, StoredCursor>()
  /** Lines a link asked for, until the tab's editor shows them. */
  const [jumps, setJumps] = createStore<Record<string, LineSelection>>({})
  /** When the text was last edited, so a non-text patch does not make a stale copy look newer. */
  const editedAt = new Map<string, number>()
  /** The text a save, reload, or revert cleared, so only the stored copy it covered is hidden. */
  const clearedPaths = new Map<string, ClearedPath>()
  const persistScopes = new Map<string, PersistScope>()
  const saveQueue = createSaveQueue()
  const watches = createWatchRegistry()
  let draftCapWarned = false
  let storageWarned = false
  let storageLimitWarned = false
  let storageForeignWarned = false
  let disposed = false
  /** Drafts stored before this run are the ones the restore banner may offer to discard. */
  const runStartedAt = Date.now()

  const warnStorage = () => {
    if (storageWarned) return

    storageWarned = true
    ctx.toast.show({ variant: "error", title: ctx.t("editor.storageFailed") })
  }

  const warnStorageNewer = () => {
    if (storageForeignWarned) return

    storageForeignWarned = true
    ctx.toast.show({ variant: "error", title: ctx.t("editor.storageNewer") })
  }

  const removeDrafts = (keys: readonly string[]) => {
    if (keys.length === 0) return

    setDrafts(
      produce((state) => {
        for (const key of keys) delete state[key]
      }),
    )

    // A removed clean draft drops its stored copy and its selection; the debounce coalesces the writes.
    for (const key of keys) {
      cursors.delete(key)
      editedAt.delete(key)
      schedulePersist(key)
    }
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
    const now = Date.now()
    // Read the text before the patch: a clear covers this copy, not every copy of the path.
    const before = drafts[key]?.text
    // The first edit in this run makes the draft the user's own, so the restore banner no longer covers it.
    const next = "text" in patch ? { ...patch, restored: false } : patch

    setDrafts(
      produce((state) => {
        state[key] = { ...state[key], ...next, updated: now }
      }),
    )

    const parts = splitDraftKey(key)
    const path = parts === undefined ? undefined : decodeFileTab(parts.tabId)

    if (parts !== undefined && path !== undefined) {
      const target = pathKey(serverOfSessionKey(parts.sessionKey), parts.directory, path)

      if (typeof patch.text === "string") {
        // Only a text edit moves the edit time; saving, reloading, and watch syncs bump `updated` too.
        editedAt.set(key, now)
        clearedPaths.delete(target)
      } else if ("text" in patch) {
        editedAt.delete(key)
        // A clear without previous text (a reload of a clean tab) covers nothing.
        if (before !== undefined) clearedPaths.set(target, { at: now, text: before })
      }
    }

    enforceDraftCap(key)

    // A finished save or reload owns the record: clear or refresh it at once instead of after the edit debounce.
    if (patch.saving === false || patch.reloading === false) flushKey(key)
    else schedulePersist(key)
  }

  const setCursor = (key: string, cursor: StoredCursor | undefined) => {
    if (cursor === undefined) cursors.delete(key)
    else cursors.set(key, cursor)
  }

  // Replaced rather than merged, so a column from an earlier link does not carry over.
  const setJump = (key: string, selection: LineSelection | undefined) => {
    setJumps(
      produce((state) => {
        if (selection) state[key] = selection
        else delete state[key]
      }),
    )
  }

  const scopeFor = (server: string, directory: string) => {
    const key = scopeKey(server, directory)
    const existing = persistScopes.get(key)

    if (existing) return existing

    try {
      const store = ctx.storage.store("drafts", {
        schema: DraftsStoreSchema,
        initial: EMPTY_DRAFTS,
        scope: { server, directory },
      })
      const scope: PersistScope = { server, directory, store }

      persistScopes.set(key, scope)

      return scope
    } catch {
      warnStorage()

      return undefined
    }
  }

  const scopeForSession = (session: PersistSession) => {
    const directory = sessionDirectory(session)

    return directory === undefined ? undefined : scopeFor(session.server.id, directory)
  }

  const scopeForKey = (key: string) => {
    const parts = splitDraftKey(key)

    return parts === undefined
      ? undefined
      : scopeFor(serverOfSessionKey(parts.sessionKey), parts.directory)
  }

  /** Writes the workspace's dirty drafts, including ones from sessions that closed in this run. */
  const flushScope = (scope: PersistScope) => {
    if (scope.timer !== undefined) {
      clearTimeout(scope.timer)
      scope.timer = undefined
    }

    if (!scope.store.ready()) {
      if (!disposed) scope.timer = setTimeout(() => flushScope(scope), PERSIST_DEBOUNCE)
      return
    }

    const plan = planScopeFlush({
      scope,
      entries: Object.entries(drafts).map(([key, draft]) => ({ key, draft })),
      stored: decodeDrafts(scope.store.value).files,
      cursor: (key) => cursors.get(key),
      editedAt: (key) => editedAt.get(key),
      clearedPaths,
    })

    if (plan.droppedPaths.length > 0 && !storageLimitWarned) {
      storageLimitWarned = true
      ctx.toast.show({ title: ctx.t("editor.storageLimit") })
    }

    const next: Drafts = { version: 1, files: plan.files }
    const writer = {
      ready: scope.store.ready(),
      known: isKnownDrafts(scope.store.value),
      disposed,
      store: scope.store,
      last: scope.last,
      next,
    }
    const result = writeScopeDrafts(writer)

    scope.last = writer.last

    // The write already resolved every tombstone of this scope, so release their copied text.
    if (result === "written" || result === "unchanged") {
      const prefix = `${scopeKey(scope.server, scope.directory)}\n`

      for (const key of clearedPaths.keys()) {
        if (key.startsWith(prefix)) clearedPaths.delete(key)
      }
    }

    if (result === "failed") warnStorage()
    else if (result === "foreign") warnStorageNewer()
  }

  const schedulePersist = (key: string, delay = PERSIST_DEBOUNCE) => {
    const scope = scopeForKey(key)

    if (!scope) return

    if (scope.timer !== undefined) clearTimeout(scope.timer)

    scope.timer = setTimeout(() => flushScope(scope), delay)
  }

  const flushKey = (key: string) => {
    const scope = scopeForKey(key)

    if (scope) flushScope(scope)
  }

  const hydrateScope = (scope: PersistScope, sessionKey: string) => {
    const plan = planScopeHydration({
      sessionKey,
      scope,
      files: decodeDrafts(scope.store.value).files,
      clearedPaths,
      runStartedAt,
      current: (key) => drafts[key],
    })

    if (plan.drafts.length > 0) {
      setDrafts(
        produce((state) => {
          for (const { key, draft } of plan.drafts) state[key] = draft
        }),
      )

      for (const { key, updated, cursor } of plan.drafts) {
        editedAt.set(key, updated)
        if (cursor !== undefined) cursors.set(key, cursor)
      }
    }

    const key = scopeKey(scope.server, scope.directory)

    if (plan.restored > 0 && !restoredScopes.has(key)) {
      restoredScopes.add(key)
      setRestoredByScope(key, plan.restored)
    }
  }

  // A draft evicted from memory stays in storage; opening its tab asks for it back.
  const hydrateSession = (session: MountedSession) => {
    const scope = scopeForSession(session)

    if (scope?.store.ready()) untrack(() => hydrateScope(scope, session.key))
  }

  // Storage loads asynchronously; every open workspace hydrates as soon as its store is ready.
  createEffect(() => {
    for (const session of ctx.sessions.list()) {
      const scope = scopeForSession(session)

      if (!scope || !scope.store.ready()) continue

      untrack(() => hydrateScope(scope, session.key))
    }
  })

  const unsavedFor = (session: MountedSession): UnsavedDraft[] => {
    const scope = persistScopes.get(scopeKey(session.server.id, session.directory))

    return collectUnsaved({
      session: { key: session.key, server: session.server.id, directory: session.directory },
      entries: Object.entries(drafts).map(([key, draft]) => ({ key, draft })),
      stored: decodeDrafts(scope?.store.value).files,
      sessions: ctx.sessions.list().map((candidate) => ({
        key: candidate.key,
        server: candidate.server.id,
        directory: sessionDirectory(candidate),
      })),
      openTabs: ctx.layout.stored(session),
      clearedPaths,
    })
  }

  /** The drafts this session's workspace keeps in memory, whichever session typed them. */
  const workspaceEntries = (session: MountedSession) =>
    Object.entries(drafts).flatMap(([key, draft]) => {
      const parts = splitDraftKey(key)

      if (
        !parts ||
        parts.directory !== session.directory ||
        serverOfSessionKey(parts.sessionKey) !== session.server.id
      ) {
        return []
      }

      return [{ key, draft }]
    })

  /** Every path the workspace still has a draft for, including one whose save is in flight. */
  const workspacePaths = (session: MountedSession) => {
    const paths = new Set<string>()

    for (const [key] of Object.entries(drafts)) {
      const parts = splitDraftKey(key)

      if (
        !parts ||
        parts.directory !== session.directory ||
        serverOfSessionKey(parts.sessionKey) !== session.server.id
      ) {
        continue
      }

      const path = decodeFileTab(parts.tabId)

      if (path !== undefined) paths.add(path)
    }

    return paths
  }

  const discardPath = (session: MountedSession, path: string) => {
    const entries = workspaceEntries(session).filter(({ key }) => {
      const parts = splitDraftKey(key)

      return parts !== undefined && decodeFileTab(parts.tabId) === path
    })
    const keys = discardableDraftKeys(entries)

    if (keys.length === 0) {
      if (entries.some(({ draft }) => isBusyDraft(draft))) {
        ctx.toast.show({ title: ctx.t("editor.discardBusy") })
        return
      }

      // No in-memory copy (a stored draft from a closed session): fall through to delete the stored record.
    }

    removeDrafts(keys)

    // A busy copy of the same path keeps its own stored record; only delete it when nothing is left to restore.
    if (workspacePaths(session).has(path)) return

    const scope = scopeForSession(session)

    if (!scope) return

    // `update` waits for storage to load, so a discard before the store is ready does not replace other drafts.
    // A store from an unknown version keeps its records: the in-memory discard still applies, but nothing is written.
    scope.store.update((stored) => {
      if (!deleteStoredDrafts(stored, [path])) warnStorageNewer()
    })
    scope.last = undefined
  }

  const discardAll = (session: MountedSession) => {
    const entries = workspaceEntries(session)
    const keys = discardableDraftKeys(entries, { restoredOnly: true })
    const scopeKeyForSession = scopeKey(session.server.id, session.directory)

    if (keys.length === 0) {
      if (entries.some(({ draft }) => draft.restored === true && isBusyDraft(draft))) {
        ctx.toast.show({ title: ctx.t("editor.discardBusy") })
        return
      }

      // Nothing restored is left in memory; clear a banner that a later edit made stale.
      setRestoredByScope(scopeKeyForSession, 0)
      restoredScopes.add(scopeKeyForSession)
      return
    }

    const removedPaths = new Set<string>()

    for (const key of keys) {
      const parts = splitDraftKey(key)
      const path = parts === undefined ? undefined : decodeFileTab(parts.tabId)

      if (path !== undefined) removedPaths.add(path)
    }

    removeDrafts(keys)

    const scope = scopeForSession(session)
    const remaining = workspacePaths(session)
    const deletePaths = [...removedPaths].filter((path) => !remaining.has(path))

    if (scope && deletePaths.length > 0) {
      // `update` waits for storage to load, so a discard before the store is ready does not replace other drafts.
      // A store from an unknown version keeps its records: the in-memory discard still applies, but nothing is written.
      scope.store.update((stored) => {
        if (!deleteStoredDrafts(stored, deletePaths)) warnStorageNewer()
      })
      scope.last = undefined
    }

    // Hide the banner when no idle restored drafts remain; a busy one is still listed in the launcher.
    const left = workspaceEntries(session).filter(
      ({ draft }) => draft.restored === true && !isBusyDraft(draft),
    ).length

    setRestoredByScope(scopeKeyForSession, left)
    if (left === 0) restoredScopes.add(scopeKeyForSession)
  }

  const confirmDiscardPath = async (session: MountedSession, path: string) => {
    const entries = workspaceEntries(session).filter(({ key }) => {
      const parts = splitDraftKey(key)

      return parts !== undefined && decodeFileTab(parts.tabId) === path
    })

    // Only skip the dialog when the path exists but every copy has a save or reload in flight.
    if (entries.length > 0 && discardableDraftKeys(entries).length === 0) {
      discardPath(session, path)
      return
    }

    const confirmed = await ctx.dialogs.confirm({
      title: ctx.t("editor.discardDraft.title"),
      description: ctx.t("editor.discardDraft.description"),
      confirm: ctx.t("editor.discardDraft.confirm"),
      danger: true,
    })

    if (confirmed) discardPath(session, path)
  }

  const confirmDiscardAll = async (session: MountedSession) => {
    const restored = workspaceEntries(session).filter(({ draft }) => draft.restored === true)

    // Nothing idle to discard, or every restored draft is busy: let `discardAll` clear a stale banner or warn.
    if (discardableDraftKeys(restored).length === 0) {
      discardAll(session)
      return
    }

    const confirmed = await ctx.dialogs.confirm({
      title: ctx.t("editor.discardAll.title"),
      description: ctx.t("editor.discardAll.description"),
      confirm: ctx.t("editor.discardAll.confirm"),
      danger: true,
    })

    if (confirmed) discardAll(session)
  }

  const warnOtherSession = (session: MountedSession, path: string) => {
    const prefix = `${activeKey(session)}\n`
    const dirtyElsewhere = Object.entries(drafts).some(([key, draft]) => {
      if (key.startsWith(prefix) || !isDirtyDraft(draft)) return false

      const parts = splitDraftKey(key)

      return (
        parts !== undefined &&
        parts.directory === session.directory &&
        serverOfSessionKey(parts.sessionKey) === session.server.id &&
        decodeFileTab(parts.tabId) === path
      )
    })

    if (dirtyElsewhere) ctx.toast.show({ title: ctx.t("editor.otherSession") })
  }

  // A closed session or a moved workspace no longer needs its clean drafts; dirty work stays.
  createEffect(() => {
    const sessions = ctx.sessions.list().map((session) => ({
      key: session.key,
      directory: session.location?.directory,
    }))
    const entries = untrack(() => Object.entries(drafts).map(([key, draft]) => ({ key, draft })))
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
    const queueKey = saveQueueKey(session.server.id, session.directory, root, path)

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

    warnOtherSession(session, path)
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
    // `baseline`/`saved` already answer the question; only read and normalize the disk when both are absent.
    const needDisk = draft?.text !== undefined && draft.baseline === undefined && draft.saved === undefined
    const disk = needDisk ? normalizeNewlines(textOf(screen.file.get(path)?.content) ?? "") : ""

    return isDirtyDraft(draft, disk)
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
        flush={flushKey}
        hydrate={hydrateSession}
        cursor={(key) => cursors.get(key)}
        setCursor={setCursor}
        jump={(key) => jumps[key]}
        clearJump={(key) => setJump(key, undefined)}
        unsaved={() => unsavedFor(props.session)}
        discard={(path) => void confirmDiscardPath(props.session, path)}
        restored={() =>
          restoredByScope[scopeKey(props.session.server.id, props.session.directory)] ?? 0
        }
        onDiscardAll={() => void confirmDiscardAll(props.session)}
        onDismissRestored={() => {
          const key = scopeKey(props.session.server.id, props.session.directory)

          setRestoredByScope(key, 0)
          // A later hydrate in this run must not bring a dismissed banner back.
          restoredScopes.add(key)
        }}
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
      setJump(key, undefined)

      if (draft && !dirty) removeDrafts([key])

      flushKey(key)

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

  // The screen resolves paths for the routed session only, so a link from any other session is left to the host.
  const linkContext = (link: Link) => {
    const session = ctx.sessions.current()
    const screen = ctx.screen.current()

    if (!session || !screen || (link.session && link.session.key !== session.key)) return undefined

    const target = linkTarget(link, screen.file)

    return target && { session, screen, target }
  }

  // The latest click wins when an earlier lookup is still running.
  let linkClicks = 0

  const openLink = async (link: Link) => {
    const found = linkContext(link)

    if (!found) return

    const { session, screen, target } = found
    const click = ++linkClicks
    const path = await linkFile(screen.file, target)

    // The user moved on while the file was looked up.
    if (click !== linkClicks || ctx.screen.current() !== screen || ctx.sessions.current()?.key !== session.key) return

    if (path === undefined) {
      // An `origin` keeps this handler from matching again, so the host shows its picker or "not found" message.
      ctx.links.open({ ...link, origin: ctx.id })
      return
    }

    // Before the tab opens, so an editor that mounts for it already sees the lines.
    setJump(draftKey(session, fileTabId(path)), target.selection)
    openFile(session, screen, path)

    // The click may come while the side region is closed.
    if (!ctx.layout.narrow() && !ctx.layout.side.opened(session)) ctx.layout.side.toggle(session)
  }

  ctx.add(LinkHandler, {
    // Above the host file view's default of 0, so a workspace file opens for editing instead.
    priority: 1,
    match: (link) => linkContext(link) !== undefined,
    // Without this, file names in messages would not be styled as links while this handler wins the match.
    exists: async (link) => {
      const found = linkContext(link)

      return found ? linkExists(found.screen.file, found.target) : false
    },
    open: (link) => void openLink(link),
  })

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

  // A quit or plugin reload can arrive before the debounce fires; write every ready workspace now.
  onCleanup(() => {
    disposed = true

    for (const scope of persistScopes.values()) {
      if (scope.store.ready()) {
        flushScope(scope)
      } else if (scope.timer !== undefined) {
        clearTimeout(scope.timer)
        scope.timer = undefined
      }
    }
  })
}
