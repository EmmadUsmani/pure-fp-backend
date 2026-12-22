/** The simulation's only source of time: it moves when an actor moves it, never by itself. */
export type FakeClock = {
  readonly now: () => number
  readonly advance: (millis: number) => void
}

export const fakeClock = (startEpochMillis = 1_700_000_000_000): FakeClock => {
  const state = { now: startEpochMillis }
  return {
    now: () => state.now,
    advance: (millis) => {
      state.now += millis
    },
  }
}
