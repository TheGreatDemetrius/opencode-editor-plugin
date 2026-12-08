/**
 * The queue key for one file write. It deliberately leaves the session out: two sessions in the same workspace must
 * serialize saves of the same file, or both can pass the read-before-write check and the last write wins silently.
 */
export function saveQueueKey(server: string, directory: string, root: string, path: string) {
  return `${server}\n${directory}\n${root}\n${path}`
}

/** Runs async work in order for each key, concurrently across different keys. */
export type SaveQueue = {
  run(key: string, task: () => Promise<void>): Promise<void>
}

export function createSaveQueue(): SaveQueue {
  const tails = new Map<string, Promise<void>>()

  return {
    run(key, task) {
      const previous = tails.get(key) ?? Promise.resolve()
      // Start the next task after the previous one settles, even when it threw.
      const next = previous.then(task, task)

      tails.set(key, next)

      const cleanup = () => {
        if (tails.get(key) === next) tails.delete(key)
      }

      // Handle the rejection here so an unobserved queue entry does not warn.
      void next.then(cleanup, cleanup)

      return next
    },
  }
}
