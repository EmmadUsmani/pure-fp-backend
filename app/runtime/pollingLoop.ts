export type PollingLoop = {
  /** Begins polling in the background and resolves at once; starting a running loop does nothing. */
  readonly start: () => Promise<void>
  /** Stops polling and resolves once the pass in flight has finished. */
  readonly stop: () => Promise<void>
}

const pause = (milliseconds: number, stopped: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, milliseconds)
    stopped.addEventListener(
      "abort",
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true },
    )
  })

/** Calls `pass` over and over, sleeping `pollMillis` after a pass that found nothing (resolved to 0). A rejected pass is logged and counts as idle. */
export const pollingLoop = (pass: () => Promise<number>, pollMillis: number, log: (message: string) => void): PollingLoop => {
  const state = { stopping: new AbortController(), running: undefined as Promise<void> | undefined }

  const poll = async (stopped: AbortSignal): Promise<void> => {
    while (!stopped.aborted) {
      const found = await pass().catch((thrown: unknown) => {
        log(`poll failed: ${thrown instanceof Error ? thrown.message : String(thrown)}`)
        return 0
      })
      if (found === 0) await pause(pollMillis, stopped)
    }
  }

  return {
    start: async () => {
      if (state.running !== undefined) return
      state.stopping = new AbortController()
      state.running = poll(state.stopping.signal)
    },
    stop: async () => {
      state.stopping.abort()
      await state.running
      state.running = undefined
    },
  }
}
