import { describe, expect, test } from "bun:test"
import { createWatchRegistry, watchKey } from "./watches"

const actions = () => {
  const calls = { sync: 0, unwatch: 0 }

  return {
    calls,
    value: {
      sync: () => {
        calls.sync++
      },
      unwatch: () => {
        calls.unwatch++
      },
    },
  }
}

describe("watchKey", () => {
  test("separates servers with the same root and path", () => {
    expect(watchKey("one", "/work", "a.ts")).not.toBe(watchKey("two", "/work", "a.ts"))
  })

  test("separates workspaces with the same server and path", () => {
    expect(watchKey("server", "/one", "a.ts")).not.toBe(watchKey("server", "/two", "a.ts"))
  })

  test("separates paths in the same workspace", () => {
    expect(watchKey("server", "/work", "a.ts")).not.toBe(watchKey("server", "/work", "b.ts"))
  })

  test("matches every view of the same file in one workspace", () => {
    expect(watchKey("server", "/work", "a.ts")).toBe(watchKey("server", "/work", "a.ts"))
  })
})

describe("createWatchRegistry", () => {
  test("syncs the first view and unwatches when it releases", () => {
    const registry = createWatchRegistry()
    const file = actions()

    const release = registry.retain("file", "tab", file.value)

    expect(file.calls).toEqual({ sync: 1, unwatch: 0 })
    expect(registry.watched("file")).toBe(true)

    release()

    expect(file.calls).toEqual({ sync: 1, unwatch: 1 })
    expect(registry.watched("file")).toBe(false)
  })

  test("releases a view only once", () => {
    const registry = createWatchRegistry()
    const file = actions()

    const release = registry.retain("file", "tab", file.value)

    release()
    release()

    expect(file.calls).toEqual({ sync: 1, unwatch: 1 })
  })

  test("keeps the watch while another view retains the file", () => {
    const registry = createWatchRegistry()
    const first = actions()
    const second = actions()

    const releaseFirst = registry.retain("file", "one", first.value)
    const releaseSecond = registry.retain("file", "two", second.value)

    expect(first.calls).toEqual({ sync: 1, unwatch: 0 })
    expect(second.calls).toEqual({ sync: 0, unwatch: 0 })

    releaseFirst()

    expect(first.calls.unwatch).toBe(0)
    expect(registry.watched("file")).toBe(true)

    releaseSecond()

    expect(registry.watched("file")).toBe(false)
    expect(second.calls.unwatch).toBe(1)
  })

  test("releases every view one owner holds", () => {
    const registry = createWatchRegistry()
    const file = actions()

    registry.retain("file", "tab", file.value)
    registry.retain("file", "tab", file.value)

    registry.releaseOwner("tab")

    expect(file.calls).toEqual({ sync: 1, unwatch: 1 })
    expect(registry.watched("file")).toBe(false)
  })

  test("releases only the views of one owner for a file", () => {
    const registry = createWatchRegistry()
    const file = actions()

    const releaseOther = registry.retain("file", "other", file.value)
    registry.retain("file", "tab", file.value)

    registry.release("file", "tab")

    expect(file.calls.unwatch).toBe(0)
    expect(registry.watched("file")).toBe(true)

    releaseOther()

    expect(file.calls.unwatch).toBe(1)
  })

  test("does nothing when a tab closes after its editor released", () => {
    const registry = createWatchRegistry()
    const file = actions()
    const release = registry.retain("file", "tab", file.value)

    release()
    registry.releaseOwner("tab")

    expect(file.calls).toEqual({ sync: 1, unwatch: 1 })
  })

  test("does nothing when an unknown owner closes", () => {
    const registry = createWatchRegistry()
    const file = actions()

    registry.retain("file", "tab", file.value)
    registry.releaseOwner("other")

    expect(file.calls).toEqual({ sync: 1, unwatch: 0 })
  })

  test("syncs again when a view returns after leaving", () => {
    const registry = createWatchRegistry()
    const file = actions()

    const first = registry.retain("file", "tab", file.value)
    first()

    expect(file.calls).toEqual({ sync: 1, unwatch: 1 })

    const second = registry.retain("file", "tab", file.value)

    expect(file.calls).toEqual({ sync: 2, unwatch: 1 })

    second()

    expect(file.calls).toEqual({ sync: 2, unwatch: 2 })
  })

  test("refreshes only a watched file", () => {
    const registry = createWatchRegistry()
    let syncs = 0
    const sync = () => {
      syncs++
    }

    registry.refresh("file", sync)

    expect(syncs).toBe(0)

    const release = registry.retain("file", "tab", actions().value)

    registry.refresh("file", sync)

    expect(syncs).toBe(1)

    release()
    registry.refresh("file", sync)

    expect(syncs).toBe(1)
  })

  test("ignores a rejected watch sync", async () => {
    const registry = createWatchRegistry()

    expect(() =>
      registry.retain("file", "tab", {
        sync: () => Promise.reject(new Error("offline")),
        unwatch: () => {},
      }),
    ).not.toThrow()

    await Promise.resolve()
  })
})
