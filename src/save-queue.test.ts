import { describe, expect, test } from "bun:test"
import { createSaveQueue, saveQueueKey } from "./save-queue"

const tick = () => Promise.resolve()

describe("saveQueueKey", () => {
  test("names one file by server, workspace, root, and path", () => {
    expect(saveQueueKey("server", "/work", "/work", "src/a.ts")).toBe("server\n/work\n/work\nsrc/a.ts")
  })

  test("separates servers, workspaces, roots, and paths", () => {
    const base = saveQueueKey("server", "/work", "/work", "src/a.ts")

    expect(saveQueueKey("other", "/work", "/work", "src/a.ts")).not.toBe(base)
    expect(saveQueueKey("server", "/other", "/work", "src/a.ts")).not.toBe(base)
    expect(saveQueueKey("server", "/work", "/other", "src/a.ts")).not.toBe(base)
    expect(saveQueueKey("server", "/work", "/work", "src/b.ts")).not.toBe(base)
  })

  test("does not include the session, so two sessions save the same file in order", async () => {
    const queue = createSaveQueue()
    const events: string[] = []
    let release = () => {}

    const gate = new Promise<void>((resolve) => {
      release = resolve
    })

    const key = saveQueueKey("server", "/work", "/work", "src/a.ts")

    const first = queue.run(key, async () => {
      events.push("first:start")
      await gate
      events.push("first:end")
    })
    const second = queue.run(key, async () => {
      events.push("second:start")
    })

    await tick()
    expect(events).toEqual(["first:start"])

    release()
    await Promise.all([first, second])
    expect(events).toEqual(["first:start", "first:end", "second:start"])
  })
})

describe("createSaveQueue", () => {
  test("runs tasks for the same key in order", async () => {
    const queue = createSaveQueue()
    const events: string[] = []
    let release = () => {}

    const gate = new Promise<void>((resolve) => {
      release = resolve
    })

    const first = queue.run("same", async () => {
      events.push("first:start")
      await gate
      events.push("first:end")
    })
    const second = queue.run("same", async () => {
      events.push("second:start")
    })

    await tick()
    expect(events).toEqual(["first:start"])

    release()
    await Promise.all([first, second])
    expect(events).toEqual(["first:start", "first:end", "second:start"])
  })

  test("runs tasks for different keys concurrently", async () => {
    const queue = createSaveQueue()
    const events: string[] = []
    let release = () => {}

    const gate = new Promise<void>((resolve) => {
      release = resolve
    })

    const first = queue.run("one", async () => {
      events.push("one:start")
      await gate
      events.push("one:end")
    })
    const second = queue.run("two", async () => {
      events.push("two:start")
      await gate
      events.push("two:end")
    })

    await tick()
    expect(events).toEqual(["one:start", "two:start"])

    release()
    await Promise.all([first, second])
    expect(events).toEqual(["one:start", "two:start", "one:end", "two:end"])
  })

  test("continues after a task throws", async () => {
    const queue = createSaveQueue()
    const events: string[] = []

    const first = queue.run("same", async () => {
      events.push("first")
      throw new Error("failed")
    })
    const second = queue.run("same", async () => {
      events.push("second")
    })

    await expect(first).rejects.toThrow("failed")
    await second

    expect(events).toEqual(["first", "second"])
  })
})
