/** The ordered record of everything that happened in a run: two runs of one seed must produce the same trace. */
export type Trace = {
  readonly add: (entry: string) => void
  readonly entries: () => readonly string[]
  /** The last `count` entries, for a failure message. */
  readonly recent: (count: number) => readonly string[]
}

export const createTrace = (): Trace => {
  const log: string[] = []
  return {
    add: (entry) => void log.push(entry),
    entries: () => [...log],
    recent: (count) => log.slice(-count),
  }
}
