/** The launcher's search state: the typed query and the result of the query that produced them. */
export interface SearchSnapshot {
  /** The text in the search field, untrimmed. */
  readonly query: string
  readonly results: readonly string[]
  /** A search for the current query is queued or in flight. */
  readonly pending: boolean
  /** The trimmed query whose results are shown; empty when there are none yet. */
  readonly resultsQuery: string
}

export interface SearchScheduler {
  /** Runs `callback` after `delay`; the returned function cancels it. */
  schedule(callback: () => void, delay: number): () => void
}

export interface FileSearchOptions {
  /** Searches for a trimmed query. Resolves to an empty list when there is no match. */
  search: (query: string, signal: AbortSignal) => Promise<readonly string[]>
  /** Receives every state change, synchronously. */
  update: (state: SearchSnapshot) => void
  /** Milliseconds to wait after typing before searching. Defaults to 200. */
  delay?: number
  scheduler?: SearchScheduler
}

export interface FileSearch {
  /** The current state. */
  snapshot(): SearchSnapshot
  /** Replaces the query and schedules a debounced search. */
  setQuery(text: string): void
  /**
   * The first result for the current query. Waits while that query's search is pending, and resolves undefined when
   * the query is empty, the search failed, or the view was disposed.
   */
  choose(): Promise<string | undefined>
  /** Stops pending work and requests; later results are ignored. */
  dispose(): void
}

const empty: SearchSnapshot = { query: "", results: [], pending: false, resultsQuery: "" }

const defaultScheduler: SearchScheduler = {
  schedule(callback, delay) {
    const timer = setTimeout(callback, delay)

    return () => clearTimeout(timer)
  },
}

const isAbort = (error: unknown) =>
  typeof error === "object" && error !== null && (error as { name?: unknown }).name === "AbortError"

export function createFileSearch(options: FileSearchOptions): FileSearch {
  const scheduler = options.scheduler ?? defaultScheduler
  const delay = options.delay ?? 200
  const waiters: Array<() => void> = []

  let state = empty
  let generation = 0
  let cancelTimer: (() => void) | undefined
  let inFlight: AbortController | undefined
  let disposed = false

  const settleWaiters = () => {
    for (const resolve of waiters.splice(0)) resolve()
  }

  const publish = (patch: Partial<SearchSnapshot>) => {
    state = { ...state, ...patch }
    options.update(state)
  }

  const run = async (query: string, current: number, controller: AbortController) => {
    let results: readonly string[]

    try {
      results = await options.search(query, controller.signal)
    } catch (error) {
      if (controller.signal.aborted || disposed || current !== generation || isAbort(error)) return

      // The SDK resolves a failed search to no results; keep that behavior when a wrapper rejects.
      results = []
    }

    if (controller.signal.aborted || disposed || current !== generation) return

    if (inFlight === controller) inFlight = undefined

    publish({ results, resultsQuery: query, pending: false })
    settleWaiters()
  }

  return {
    snapshot() {
      return state
    },
    setQuery(value) {
      if (disposed) return

      const query = value.trim()
      const current = ++generation

      cancelTimer?.()
      cancelTimer = undefined
      inFlight?.abort()
      inFlight = undefined

      publish({ query: value, results: [], resultsQuery: "", pending: query.length > 0 })

      if (!query) {
        settleWaiters()
        return
      }

      cancelTimer = scheduler.schedule(() => {
        cancelTimer = undefined

        const controller = new AbortController()
        inFlight = controller

        void run(query, current, controller)
      }, delay)
    },
    async choose() {
      if (disposed) return undefined

      const query = state.query.trim()

      if (!query) return undefined

      if (state.pending) {
        await new Promise<void>((resolve) => waiters.push(resolve))
      }

      if (disposed) return undefined

      const current = state.query.trim()

      if (!current || current !== state.resultsQuery) return undefined

      return state.results[0]
    },
    dispose() {
      if (disposed) return

      disposed = true
      generation += 1
      cancelTimer?.()
      cancelTimer = undefined
      inFlight?.abort()
      inFlight = undefined
      settleWaiters()
    },
  }
}
