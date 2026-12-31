import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { eventAt, eventVersions, o1, play, sent, type Happening } from "./live.fixtures.ts"

const runs = { numRuns: 1000 }

const event = (version: number): Happening => ({ tag: "event", orderId: o1, version })

/**
 * What a connection that joined the topic at `joined` can see: every version after `joined`, in order, some of them
 * repeated later; and one snapshot, read at a version from `joined` on, that arrives at any point.
 */
const arrivals = fc
  .record({
    joined: fc.integer({ min: 1, max: 5 }),
    changes: fc.integer({ min: 0, max: 6 }),
  })
  .chain(({ joined, changes }) =>
    fc.record({
      joined: fc.constant(joined),
      last: fc.constant(joined + changes),
      snapshotVersion: fc.integer({ min: joined, max: joined + changes }),
      repeats: fc.array(fc.nat({ max: Math.max(changes - 1, 0) }), { maxLength: 5 }),
      snapshotAt: fc.nat({ max: changes + 5 }),
      repeatAt: fc.array(fc.nat({ max: changes + 5 }), { maxLength: 5 }),
    }),
  )

/** The topic's events in order, with the repeats put back in at their positions, and the snapshot at its position. */
const interleave = ({ joined, last, snapshotVersion, repeats, snapshotAt, repeatAt }: {
  readonly joined: number
  readonly last: number
  readonly snapshotVersion: number
  readonly repeats: readonly number[]
  readonly snapshotAt: number
  readonly repeatAt: readonly number[]
}): readonly Happening[] => {
  const versions = Array.from({ length: last - joined }, (_, index) => joined + 1 + index)
  const withRepeats = repeats.reduce<readonly number[]>((all, repeat, index) => {
    const original = versions[repeat]
    if (original === undefined) return all
    const position = Math.max(all.indexOf(original) + 1, Math.min(repeatAt[index] ?? 0, all.length))
    return [...all.slice(0, position), original, ...all.slice(position)]
  }, versions)
  const position = Math.min(snapshotAt, withRepeats.length)
  return [
    { tag: "subscribe", orderId: o1 },
    ...withRepeats.slice(0, position).map(event),
    { tag: "snapshot", orderId: o1, version: snapshotVersion },
    ...withRepeats.slice(position).map(event),
  ]
}

describe("a connection that has joined the topic before the snapshot was read", () => {
  it("sends the snapshot and then every later version once and in order, however the events and the snapshot interleave", async () => {
    await fc.assert(
      fc.property(arrivals, (shape) => {
        const messages = sent(play(interleave(shape)).outputs)
        expect(messages[0]).toMatchObject({ type: "snapshot", version: shape.snapshotVersion })
        const versions = eventVersions(messages)
        const expected = Array.from({ length: shape.last - shape.snapshotVersion }, (_, index) => shape.snapshotVersion + 1 + index)
        expect(versions).toEqual(expected)
        messages.forEach((message) => {
          if (message.type === "event") expect(message.event).toEqual(eventAt(message.version))
        })
      }),
      runs,
    )
  })

  it("is not vacuous: snapshots land before, among and after the events, and repeats occur", async () => {
    const shapes = await fc.sample(arrivals, { numRuns: 500, seed: 7 })
    const runsOf = shapes.map((shape) => {
      const happenings = interleave(shape)
      const events = happenings.filter((happening) => happening.tag === "event")
      return {
        snapshotPosition: happenings.findIndex((happening) => happening.tag === "snapshot"),
        events: events.length,
        distinctEvents: new Set(events.map((happening) => happening.version)).size,
      }
    })
    expect(runsOf.some(({ snapshotPosition }) => snapshotPosition === 1)).toBe(true)
    expect(runsOf.some(({ snapshotPosition, events }) => snapshotPosition > 1 && snapshotPosition <= events)).toBe(true)
    expect(runsOf.some(({ snapshotPosition, events }) => events > 0 && snapshotPosition === events + 1)).toBe(true)
    expect(runsOf.some(({ events, distinctEvents }) => events > distinctEvents)).toBe(true)
  })
})

describe("whatever arrives", () => {
  const anything = fc.array(
    fc.oneof(
      fc.integer({ min: 1, max: 8 }).map(event),
      fc.integer({ min: 1, max: 8 }).map((version): Happening => ({ tag: "snapshot", orderId: o1, version })),
    ),
    { maxLength: 20 },
  )

  it("never sends an event twice, out of order, or older than the snapshot, and nothing before the snapshot", async () => {
    await fc.assert(
      fc.property(anything, (happenings) => {
        const messages = sent(play([{ tag: "subscribe", orderId: o1 }, ...happenings]).outputs)
        const [first, ...rest] = messages
        if (first === undefined) return
        expect(first.type).toBe("snapshot")
        const versions = eventVersions(rest)
        expect(versions).toEqual([...new Set(versions)].sort((left, right) => left - right))
        if (first.type === "snapshot") versions.forEach((version) => expect(version).toBeGreaterThan(first.version))
        expect(rest.filter((message) => message.type === "snapshot")).toEqual([])
      }),
      runs,
    )
  })
})
