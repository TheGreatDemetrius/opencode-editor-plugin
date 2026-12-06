import { describe, expect, test } from "bun:test"
import { createFileSearch, type SearchSnapshot } from "./search"

interface Deferred<T> {
  promise: Promise<T>
  resolve(value: T): void
  reject(error: unknown): void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })

  return { promise, resolve, reject }
}

function scheduler() {
  let next = 0
  const timers = new Map<number, { callback: () => void; canceled: boolean }>()

  return {
    schedule(callback: () => void) {
      const id = ++next
      timers.set(id, { callback, canceled: false })

      return () => {
        const timer = timers.get(id)

        if (timer) timer.canceled = true
      }
    },
    run() {
      const pending = [...timers.values()]
      timers.clear()

      for (const timer of pending) {
        if (!timer.canceled) timer.callback()
      }
    },
  }
}

function setup() {
  const timers = scheduler()
  const updates: SearchSnapshot[] = []
  const requests: Array<{ query: string; signal: AbortSignal; result: Deferred<readonly string[]> }> = []

  const search = (query: string, signal: AbortSignal) => {
    const result = deferred<readonly string[]>()

    requests.push({ query, signal, result })

    return result.promise
  }

  const controller = createFileSearch({
    search,
    update: (state) => updates.push(state),
    scheduler: timers,
    delay: 200,
  })

  return { controller, timers, updates, requests }
}

const tick = () => Promise.resolve()

describe("createFileSearch", () => {
  test("searches only the latest query after the debounce", () => {
    const { controller, timers, requests } = setup()

    controller.setQuery("f")
    controller.setQuery("fi")

    expect(requests).toEqual([])

    timers.run()

    expect(requests.map((request) => request.query)).toEqual(["fi"])
  })

  test("aborts the previous request when the query changes", () => {
    const { controller, timers, requests } = setup()

    controller.setQuery("a")
    timers.run()

    const first = requests[0]!

    controller.setQuery("ab")

    expect(first.signal.aborted).toBe(true)

    timers.run()

    expect(requests.map((request) => request.query)).toEqual(["a", "ab"])
  })

  test("ignores an out-of-order result from a stale query", async () => {
    const { controller, timers, requests } = setup()

    controller.setQuery("a")
    timers.run()
    controller.setQuery("ab")
    timers.run()

    requests[1]!.result.resolve(["ab.ts"])
    await tick()

    expect(controller.snapshot()).toMatchObject({
      query: "ab",
      results: ["ab.ts"],
      resultsQuery: "ab",
      pending: false,
    })

    requests[0]!.result.resolve(["a.ts"])
    await tick()

    expect(controller.snapshot().results).toEqual(["ab.ts"])
  })

  test("waits for a pending search before choosing", async () => {
    const { controller, timers, requests } = setup()

    controller.setQuery("a")
    timers.run()

    const choice = controller.choose()
    let chosen: string | undefined

    void choice.then((path) => (chosen = path))

    await tick()

    expect(chosen).toBeUndefined()
    expect(controller.snapshot().pending).toBe(true)

    requests[0]!.result.resolve(["a.ts"])
    await choice

    expect(chosen).toBe("a.ts")
  })

  test("waits through the debounce before choosing", async () => {
    const { controller, timers, requests } = setup()

    controller.setQuery("a")

    const choice = controller.choose()

    timers.run()
    requests[0]!.result.resolve(["a.ts"])

    expect(await choice).toBe("a.ts")
  })

  test("chooses nothing for an empty query", async () => {
    const { controller, timers, requests } = setup()

    controller.setQuery("   ")

    expect(await controller.choose()).toBeUndefined()
    expect(requests).toEqual([])

    timers.run()

    expect(requests).toEqual([])
    expect(controller.snapshot()).toMatchObject({
      query: "   ",
      results: [],
      resultsQuery: "",
      pending: false,
    })
  })

  test("never chooses a result from a stale query", async () => {
    const { controller, timers, requests } = setup()

    controller.setQuery("a")
    timers.run()
    requests[0]!.result.resolve(["a.ts"])
    await tick()

    expect(controller.snapshot().results).toEqual(["a.ts"])

    controller.setQuery("b")

    const choice = controller.choose()

    timers.run()
    requests[1]!.result.resolve(["b.ts"])

    expect(await choice).toBe("b.ts")
  })

  test("treats a failed search as no results", async () => {
    const { controller, timers, requests } = setup()

    controller.setQuery("a")
    timers.run()
    requests[0]!.result.reject(new Error("server error"))
    await tick()

    expect(controller.snapshot()).toMatchObject({
      results: [],
      resultsQuery: "a",
      pending: false,
    })
    expect(await controller.choose()).toBeUndefined()
  })

  test("aborts and stops updating once disposed", async () => {
    const { controller, timers, requests, updates } = setup()

    controller.setQuery("a")
    timers.run()

    const choice = controller.choose()
    const request = requests[0]!

    controller.dispose()

    expect(request.signal.aborted).toBe(true)
    expect(await choice).toBeUndefined()

    const count = updates.length

    controller.setQuery("b")

    request.result.resolve(["a.ts"])
    await tick()

    expect(updates).toHaveLength(count)
    expect(controller.snapshot().results).toEqual([])
  })
})
