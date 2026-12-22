/** A seeded generator: the same seed gives the same sequence on every machine. */
export type SeededRandom = {
  /** A number in [0, 1). */
  readonly next: () => number
  /** An integer in [min, max], both included. */
  readonly int: (min: number, max: number) => number
  readonly chance: (probability: number) => boolean
  readonly pick: <A>(items: readonly A[]) => A
  /** An item chosen with probability proportional to its weight. */
  readonly weighted: <A>(choices: readonly (readonly [A, number])[]) => A
}

/** mulberry32: 32 bits of state, one multiply-xorshift round per number. */
const mulberry32 = (seed: number): (() => number) => {
  const state = { value: seed >>> 0 }
  return () => {
    state.value = (state.value + 0x6d2b79f5) >>> 0
    const mixed = Math.imul(state.value ^ (state.value >>> 15), state.value | 1)
    const scrambled = mixed ^ (mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61))
    return ((scrambled ^ (scrambled >>> 14)) >>> 0) / 4294967296
  }
}

export const seededRandom = (seed: number): SeededRandom => {
  const next = mulberry32(seed)
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1))
  const pick = <A>(items: readonly A[]): A => {
    const chosen = items[Math.floor(next() * items.length)]
    if (chosen === undefined) throw new Error("pick from an empty list")
    return chosen
  }
  return {
    next,
    int,
    chance: (probability) => next() < probability,
    pick,
    weighted: (choices) => {
      const total = choices.reduce((sum, [, weight]) => sum + weight, 0)
      const roll = next() * total
      const chosen = choices.reduce<{ readonly upTo: number; readonly item: (typeof choices)[number][0] | undefined }>(
        (state, [item, weight]) => {
          const upTo = state.upTo + weight
          return state.item === undefined && roll < upTo ? { upTo, item } : { ...state, upTo }
        },
        { upTo: 0, item: undefined },
      )
      return (chosen.item ?? choices[choices.length - 1]?.[0]) as (typeof choices)[number][0]
    },
  }
}
