/** What a watched file needs: the server watch `sync` starts and the `unwatch` that stops it. */
export interface WatchActions {
  sync: () => void | Promise<void>
  unwatch: () => void
}

/**
 * Retained views per file. A path stays watched until the last view that retained it unmounts, so closing a
 * tab in one session cannot unwatch a file still shown elsewhere in the same workspace.
 */
export interface WatchRegistry {
  /** Registers one view and syncs the file when it is the first. Returns an idempotent release. */
  retain(key: string, owner: string, actions: WatchActions): () => void
  /** Releases the views one owner holds for a file, such as when its tab closes. */
  release(key: string, owner: string): void
  /** Releases every view an owner holds, without needing the file key it was retained under. */
  releaseOwner(owner: string): void
  /** Whether any view still holds the file. */
  watched(key: string): boolean
  /** Syncs a watched file, such as when its tab gains focus. Does nothing for an unwatched one. */
  refresh(key: string, sync: () => void | Promise<void>): void
}

/** The watch key shared by every view of a file in the same workspace. */
export function watchKey(serverID: string, root: string, path: string) {
  return `${serverID}\n${root}\n${path}`
}

interface Entry {
  count: number
  actions: WatchActions
  owners: Map<string, Set<symbol>>
}

const settle = (result: void | Promise<void>) => {
  // A watch sync reports its own failures; an unobserved rejection here would only warn.
  if (result && typeof (result as Promise<void>).then === "function") void (result as Promise<void>).catch(() => {})
}

export function createWatchRegistry(): WatchRegistry {
  const entries = new Map<string, Entry>()
  const tokens = new Map<symbol, { key: string; owner: string }>()

  const releaseToken = (token: symbol) => {
    const found = tokens.get(token)

    if (!found) return

    tokens.delete(token)

    const entry = entries.get(found.key)

    if (!entry) return

    const ownerTokens = entry.owners.get(found.owner)

    if (!ownerTokens) return

    ownerTokens.delete(token)

    if (ownerTokens.size === 0) entry.owners.delete(found.owner)

    entry.count -= 1

    if (entry.count > 0) return

    entries.delete(found.key)
    entry.actions.unwatch()
  }

  return {
    retain(key, owner, actions) {
      let entry = entries.get(key)

      if (entry) {
        entry.actions = actions
      } else {
        entry = { count: 0, actions, owners: new Map() }
        entries.set(key, entry)
      }

      const token = Symbol(key)
      tokens.set(token, { key, owner })

      let ownerTokens = entry.owners.get(owner)

      if (!ownerTokens) {
        ownerTokens = new Set()
        entry.owners.set(owner, ownerTokens)
      }

      ownerTokens.add(token)
      entry.count += 1

      if (entry.count === 1) settle(actions.sync())

      return () => releaseToken(token)
    },
    release(key, owner) {
      const ownerTokens = entries.get(key)?.owners.get(owner)

      if (!ownerTokens) return

      for (const token of [...ownerTokens]) releaseToken(token)
    },
    releaseOwner(owner) {
      for (const token of [...tokens.keys()]) {
        if (tokens.get(token)?.owner === owner) releaseToken(token)
      }
    },
    watched(key) {
      return (entries.get(key)?.count ?? 0) > 0
    },
    refresh(key, sync) {
      if (!entries.get(key)) return

      settle(sync())
    },
  }
}
