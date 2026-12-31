/**
 * The outbox relay and one consumer, as a protocol. `runOnce` is a transaction that claims the oldest unsent rows,
 * publishes them in order, and marks the published ones sent when it commits; the consumer reads the bus log in order
 * and drops an event whose id it has applied. The model is abstract: it does not import the relay, it mirrors its steps.
 *
 * One relay runs at a time. Concurrent relays are kept apart by `FOR UPDATE SKIP LOCKED` (a row is never in two
 * transactions), which this model does not explore; their batches can interleave, so the order check below is for one relay.
 */

type Aggregate = "a" | "b"
type OutboxEvent = { readonly id: string; readonly aggregate: Aggregate; readonly sequence: number }

/** The events the domain writes, in `created_at` order. Each `insert()` adds the next one to the outbox. */
const EVENTS: readonly OutboxEvent[] = [
  { id: "a1", aggregate: "a", sequence: 1 },
  { id: "a2", aggregate: "a", sequence: 2 },
  { id: "b1", aggregate: "b", sequence: 1 },
  { id: "a3", aggregate: "a", sequence: 3 },
]

const BATCH_SIZE = 2
/** Crashes and rejected publishes the run may suffer, together. */
const FAULT_BUDGET = 2

/** How many of `EVENTS` are in the outbox. */
let inserted = 0
/** Ids of the rows marked sent. */
let sent: string[] = []

/** Whether a relay transaction is open. */
let claimed = false
/** The rows that transaction claimed, and how many of them it has published so far. */
let batch: string[] = []
let published = 0

/** Everything the bus accepted, in order. A crash after a publish makes the next run publish it again. */
let log: string[] = []

/** How much of `log` the consumer has read, and the ids it applied. */
let cursor = 0
let applied: string[] = []

let faults = 0

const unsent = (): string[] =>
  EVENTS.slice(0, inserted)
    .map(({ id }) => id)
    .filter((id) => !sent.includes(id))

/**
 * The domain commits one more event to the outbox.
 * @fair
 */
export const insert = () => {
  if (inserted >= EVENTS.length) return
  inserted = inserted + 1
}

/**
 * The relay opens its transaction and claims the oldest unsent rows.
 * @fair
 */
export const claim = () => {
  if (claimed) return
  const rows = unsent().slice(0, BATCH_SIZE)
  if (rows.length === 0) return
  claimed = true
  batch = rows
  published = 0
}

/**
 * The relay publishes the next claimed row.
 * @fair
 */
export const publish = () => {
  if (!claimed || published >= batch.length) return
  log = [...log, batch[published]!]
  published = published + 1
}

/** The bus rejects the next publish: the batch stops there and only the rows before it will be marked sent. */
export const rejectPublish = () => {
  if (!claimed || published >= batch.length || faults >= FAULT_BUDGET) return
  batch = batch.slice(0, published)
  faults = faults + 1
}

/**
 * The relay marks the published rows sent and commits.
 * @fair
 */
export const commit = () => {
  if (!claimed || published < batch.length) return
  sent = [...sent, ...batch]
  claimed = false
  batch = []
  published = 0
}

/** The relay dies with its transaction open: the rows stay unsent, and what it published stays on the bus. */
export const crash = () => {
  if (!claimed || faults >= FAULT_BUDGET) return
  claimed = false
  batch = []
  published = 0
  faults = faults + 1
}

/**
 * The consumer reads the next event on the bus and applies it unless it has applied that id before.
 * @fair
 */
export const consume = () => {
  if (cursor >= log.length) return
  const id = log[cursor]!
  cursor = cursor + 1
  if (applied.includes(id)) return
  applied = [...applied, id]
}

const eventOf = (id: string): OutboxEvent => EVENTS.find((event) => event.id === id)!

/** In `ids`, every event comes after all the earlier events of its aggregate. */
const inOrderPerAggregate = (ids: readonly string[]): boolean =>
  ids.every((id, position) => {
    const { aggregate, sequence } = eventOf(id)
    const before = ids.slice(0, position).map(eventOf)
    return EVENTS.filter((event) => event.aggregate === aggregate && event.sequence < sequence).every((earlier) =>
      before.some(({ id: seen }) => seen === earlier.id),
    )
  })

/** Never applied twice: the consumer's dedup on the event id holds even though the bus repeats events. */
export const neverAppliedTwice = () => new Set(applied).size === applied.length

/** The relay never marks a row sent unless the bus accepted it, so a commit cannot lose an event. */
export const sentWasPublished = () => sent.every((id) => log.includes(id))

/** The bus never gets an event before the earlier events of its aggregate. */
export const publishedInOrderPerAggregate = () => inOrderPerAggregate(log)

/** The consumer applies the events of an aggregate in order. */
export const appliedInOrderPerAggregate = () => inOrderPerAggregate(applied)

/** Never lost: every event the domain wrote is eventually applied, whatever the crashes and rejections. @eventually */
export const neverLost = () => applied.length === EVENTS.length
