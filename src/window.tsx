import { createEffect, onCleanup, Show, untrack } from "solid-js"
import { createStore, produce } from "solid-js/store"
import {
  Command,
  MenuItem,
  Panel,
  type ConfirmOptions,
  type IconName,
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
import { fileName, isFileMissing, normalizeNewlines, textOf, workspacePath } from "./file"
import { reloadFile, saveFile } from "./operations"
import { PanelView } from "./panel-view"
import {
  DraftsSchema,
  EMPTY_DRAFTS,
  PERSIST_DEBOUNCE,
  decodeDrafts,
  draftToStored,
  mergeStoredDraft,
  pruneStoredDrafts,
  resolveStoredDraft,
  writeStoredDrafts,
  type Drafts,
  type StoredCursor,
  type StoredDraft,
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
  store: Persisted<Drafts>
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

/** The workspace identity: the storage scope, and the key the restore count is kept under. */
const scopeKey = (server: string, directory: string) => `${server}\n${directory}`

/** One file inside a workspace, for save and clear tombstones. */
const pathKey = (server: string, directory: string, path: string) => `${scopeKey(server, directory)}\n${path}`

/** The server part of `${server id}\n${session id}`. */
const serverOfSessionKey = (key: string) => {
  const split = key.lastIndexOf("\n")

  return split === -1 ? key : key.slice(0, split)
}

export const setup: Plugin.Setup<typeof definition> = (ctx) => {
  const [drafts, setDrafts] = createStore<Record<string, Draft>>({})
  const [active, setActive] = createStore<Record<string, string>>({})
  // One restore count per workspace: the banner shows the drafts that came back after this run started.
  const [restoredByScope, setRestoredByScope] = createStore<Record<string, number>>({})
  const restoredScopes = new Set<string>()
  const cursors = new Map<string, StoredCursor>()
  /** When the text was last edited, so a non-text patch does not make a stale copy look newer. */
  const editedAt = new Map<string, number>()
  /** When a path was cleared or saved, so an untouched copy in another session cannot restore it. */
  const clearedPaths = new Map<string, number>()
  const persistScopes = new Map<string, PersistScope>()
  const saveQueue = createSaveQueue()
  const watches = createWatchRegistry()
  let draftCapWarned = false
  let storageWarned = false
  let storageLimitWarned = false
  let disposed = false
  /** Drafts stored before this run are the ones the restore banner may offer to discard. */
  const runStartedAt = Date.now()

  const warnStorage = () => {
    if (storageWarned) return

    storageWarned = true
    ctx.toast.show({ variant: "error", title: ctx.t("editor.storageFailed") })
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
        clearedPaths.set(target, now)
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

  const scopeFor = (server: string, directory: string) => {
    const key = scopeKey(server, directory)
    const existing = persistScopes.get(key)

    if (existing) return existing

    try {
      const store = ctx.storage.store("drafts", {
        schema: DraftsSchema,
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

    const files = { ...decodeDrafts(scope.store.value).files }
    const touched = new Set<string>()
    /** The newest dirty copy per path, timed by when its text last changed. */
    const latest = new Map<string, { updated: number; stored: StoredDraft }>()

    for (const [key, draft] of Object.entries(drafts)) {
      const parts = splitDraftKey(key)

      if (
        !parts ||
        parts.directory !== scope.directory ||
        serverOfSessionKey(parts.sessionKey) !== scope.server
      ) {
        continue
      }

      const path = decodeFileTab(parts.tabId)
      if (path === undefined) continue

      touched.add(path)

      const stored = draftToStored(draft, cursors.get(key))
      if (stored === undefined) continue

      const updated = editedAt.get(key) ?? stored.updated
      const current = latest.get(path)

      if (current !== undefined && updated < current.updated) continue

      // The same path can have a copy in two sessions. The copy whose text changed last is the one storage keeps.
      latest.set(path, { updated, stored: stored.updated === updated ? stored : { ...stored, updated } })
    }

    const prefix = `${scopeKey(scope.server, scope.directory)}\n`

    // A path whose draft was cleared before its debounce still needs its stored entry removed.
    for (const key of clearedPaths.keys()) {
      if (key.startsWith(prefix)) touched.add(key.slice(prefix.length))
    }

    for (const path of touched) {
      const cleared = clearedPaths.get(pathKey(scope.server, scope.directory, path)) ?? 0
      const stored = resolveStoredDraft(files[path], latest.get(path), cleared)

      // A save, reload, or discard in one session also clears an untouched copy that another session still shows.
      if (stored !== undefined) files[path] = stored
      else delete files[path]
    }

    const pruned = pruneStoredDrafts(files)

    if (Object.keys(pruned).length < Object.keys(files).length && !storageLimitWarned) {
      storageLimitWarned = true
      ctx.toast.show({ title: ctx.t("editor.storageLimit") })
    }

    const next: Drafts = { version: 1, files: pruned }
    const serialized = JSON.stringify(next)

    if (writeStoredDrafts(scope, next, serialized) === "failed") warnStorage()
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
    const value = decodeDrafts(scope.store.value)
    const prefix = `${sessionKey}\n${scope.directory}\n`
    let added = 0

    setDrafts(
      produce((state) => {
        for (const [path, stored] of Object.entries(value.files)) {
          const cleared = clearedPaths.get(pathKey(scope.server, scope.directory, path))

          // A save that finished while storage was loading is newer than the record being hydrated.
          if (cleared !== undefined && stored.updated <= cleared) continue

          const key = `${prefix}${fileTabId(path)}`
          const next = mergeStoredDraft(state[key], stored)

          if (!next) continue

          // A draft stored before this run is what the banner offers to discard; one stored earlier in this run is
          // already the user's current work, so it must not claim to be "restored".
          const restored = stored.updated < runStartedAt

          state[key] = restored ? { ...next, restored: true } : next
          editedAt.set(key, stored.updated)
          if (stored.cursor !== undefined) cursors.set(key, stored.cursor)
          if (restored) added += 1
        }
      }),
    )

    if (added > 0 && !restoredScopes.has(scopeKey(scope.server, scope.directory))) {
      restoredScopes.add(scopeKey(scope.server, scope.directory))
      setRestoredByScope(scopeKey(scope.server, scope.directory), added)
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
    const rows = new Map<string, UnsavedDraft>()
    const openSessions = new Set(
      ctx.sessions
        .list()
        .filter(
          (candidate) =>
            candidate.server.id === session.server.id &&
            sessionDirectory(candidate) === session.directory,
        )
        .map((candidate) => candidate.key),
    )
    const openPaths = new Set(
      ctx.layout.stored(session).flatMap((id) => {
        const path = decodeFileTab(id)

        return path === undefined ? [] : [path]
      }),
    )

    const known = new Set<string>()

    for (const [key, draft] of Object.entries(drafts)) {
      const parts = splitDraftKey(key)

      if (
        !parts ||
        parts.directory !== session.directory ||
        serverOfSessionKey(parts.sessionKey) !== session.server.id
      ) {
        continue
      }

      const path = decodeFileTab(parts.tabId)

      if (path === undefined) continue

      // Any in-memory draft, clean or dirty, is newer than what storage still holds for that path.
      known.add(path)

      if (!isDirtyDraft(draft)) continue

      const updated = draft.updated ?? 0
      const current = rows.get(path)

      if (current && current.updated > updated) continue

      rows.set(path, {
        path,
        updated,
        size: (draft.text?.length ?? 0) * 2,
        closed: !openSessions.has(parts.sessionKey),
      })
    }

    const scope = persistScopes.get(scopeKey(session.server.id, session.directory))

    for (const [path, stored] of Object.entries(decodeDrafts(scope?.store.value).files)) {
      if (rows.has(path) || known.has(path)) continue

      const cleared = clearedPaths.get(pathKey(session.server.id, session.directory, path))
      if (cleared !== undefined && stored.updated <= cleared) continue

      rows.set(path, {
        path,
        updated: stored.updated,
        size: stored.text.length * 2,
        closed: !openPaths.has(path),
      })
    }

    return [...rows.values()].sort((a, b) => b.updated - a.updated)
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
    scope.store.update((stored) => {
      delete stored.files[path]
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
      scope.store.update((stored) => {
        for (const path of deletePaths) delete stored.files[path]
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
        flush={flushKey}
        hydrate={hydrateSession}
        cursor={(key) => cursors.get(key)}
        setCursor={setCursor}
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
