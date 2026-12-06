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
