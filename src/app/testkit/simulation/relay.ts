import type { MemoryOrderStore } from "../../../modules/orders/index.ts"
import type { MemoryStockStore } from "../../../modules/inventory/index.ts"
import type { EventBus, OutboxEvent } from "@pure-fp-backend/framework/outbox"

const row = (aggregatetype: "order" | "stock", index: number, payload: { readonly type: string }): OutboxEvent => ({
  id: `${aggregatetype}:${index}`,
  aggregatetype,
  aggregateid: "",
  type: payload.type,
  payload,
})

export type MemoryRelayOptions = {
  readonly orders: MemoryOrderStore
  readonly stock: MemoryStockStore
  readonly bus: EventBus
  /** Rows claimed per run. Default 5. */
  readonly batchSize?: number
  /** Asked once per batch, after its events were published and before they are marked: true kills the relay there. */
  readonly crashBeforeMark?: () => boolean
}

export type MemoryRelay = {
  /** One batch, like the Postgres relay's `runOnce`: resolves to how many events it published and marked. */
  readonly runOnce: () => Promise<number>
  /** Every row of the outbox, in order: what the stores saved. */
  readonly rows: () => readonly OutboxEvent[]
  readonly unsent: () => readonly OutboxEvent[]
}

/**
 * The outbox relay's protocol over the memory stores, which have no database to hold an outbox table. Their recorded events
 * are the rows (`order:<n>` and `stock:<n>`, in the order the stores saved them). A batch is the first unsent rows, published
 * in order up to the first rejection, then marked sent; a crash after publishing and before marking leaves the batch unsent,
 * so the next run publishes it again.
 */
export const createMemoryRelay = ({ orders, stock, bus, batchSize = 5, crashBeforeMark = () => false }: MemoryRelayOptions): MemoryRelay => {
  const sent = new Set<string>()

  const rows = (): readonly OutboxEvent[] => [
    ...orders.savedEvents().map((event, index) => row("order", index, event)),
    ...stock.savedEvents().map((event, index) => row("stock", index, event)),
  ]
  const unsent = () => rows().filter(({ id }) => !sent.has(id))

  const publishInOrder = async (batch: readonly OutboxEvent[]): Promise<readonly OutboxEvent[]> => {
    const published: OutboxEvent[] = []
    for (const event of batch) {
      try {
        await bus.publish(event)
      } catch {
        break
      }
      published.push(event)
    }
    return published
  }

  return {
    rows,
    unsent,
    runOnce: async () => {
      const published = await publishInOrder(unsent().slice(0, batchSize))
      if (crashBeforeMark()) throw new Error("the relay died after publishing and before marking")
      published.forEach(({ id }) => sent.add(id))
      return published.length
    },
  }
}
