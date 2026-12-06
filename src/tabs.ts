export const LAUNCHER = "launcher"

const PREFIX = "file:"

export function fileTabId(path: string) {
  return `${PREFIX}${encodeURIComponent(path)}`
}

export function decodeFileTab(id: string) {
  if (!id.startsWith(PREFIX)) return undefined

  try {
    return decodeURIComponent(id.slice(PREFIX.length)) || undefined
  } catch {
    return undefined
  }
}

/** A tab cache keyed by the screen that owns the files, then the tab id. */
export interface TabCache<T> {
  get(screen: object, id: string): T | undefined
  set(screen: object, id: string, value: T): void
  delete(screen: object, id: string): void
}

/** Keeps cached tabs from outliving the screen they were built for. */
export function createTabCache<T>(): TabCache<T> {
  const screens = new WeakMap<object, Map<string, T>>()

  const tabsFor = (screen: object) => {
    let tabs = screens.get(screen)

    if (!tabs) {
      tabs = new Map()
      screens.set(screen, tabs)
    }

    return tabs
  }

  return {
    get: (screen, id) => tabsFor(screen).get(id),
    set: (screen, id, value) => tabsFor(screen).set(id, value),
    delete: (screen, id) => {
      tabsFor(screen).delete(id)
    },
  }
}
