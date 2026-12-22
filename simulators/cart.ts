/**
 * A stand-in for a cart service this application does not own. It owns the topic `cart.checked_out` and
 * publishes one event to it every few seconds, as a real cart service would when a shopper checks out:
 * the key is the cart id and the `event-id` header is the id a consumer deduplicates on.
 *
 *   KAFKA_BROKERS=localhost:59092 node simulators/cart.ts
 *
 * `CART_INTERVAL_MILLIS` sets the time between events (default 3000).
 */
import { randomUUID } from "node:crypto"
import { ProduceAcks, Producer, stringSerializers } from "@platformatic/kafka"

export const cartTopic = "cart.checked_out"

/** The cart service's published contract: what one `cart.checked_out` message carries. */
export type CartCheckedOutEvent = {
  readonly cartId: string
  readonly lines: readonly { readonly sku: string; readonly quantity: number; readonly unitPriceCents: number }[]
}

const catalogue = [
  { sku: "sku-a", unitPriceCents: 500 },
  { sku: "sku-b", unitPriceCents: 250 },
] as const

/** A cart with one to two lines of the demo catalogue, one to three units each. */
export const randomCart = (random: () => number = Math.random): CartCheckedOutEvent => ({
  cartId: `cart-${randomUUID().slice(0, 8)}`,
  lines: catalogue.slice(0, 1 + Math.floor(random() * catalogue.length)).map(({ sku, unitPriceCents }) => ({
    sku,
    quantity: 1 + Math.floor(random() * 3),
    unitPriceCents,
  })),
})

export type CartSimulator = {
  /** Publishes one event and resolves once the broker has it; returns the event's id. */
  publish(cart?: CartCheckedOutEvent, eventId?: string): Promise<string>
  close(): Promise<void>
}

export const cartSimulator = ({ brokers, topic = cartTopic }: { readonly brokers: readonly string[]; readonly topic?: string }): CartSimulator => {
  const producer = new Producer({
    clientId: "cart-simulator",
    bootstrapBrokers: [...brokers],
    serializers: stringSerializers,
    acks: ProduceAcks.ALL,
    autocreateTopics: true,
  })
  return {
    publish: async (cart = randomCart(), eventId = randomUUID()) => {
      await producer.send({ messages: [{ topic, key: cart.cartId, value: JSON.stringify(cart), headers: { "event-id": eventId } }] })
      return eventId
    },
    close: () => producer.close(),
  }
}

if (import.meta.main) {
  const brokers = (process.env["KAFKA_BROKERS"] ?? "localhost:59092").split(",")
  const intervalMillis = Number(process.env["CART_INTERVAL_MILLIS"] ?? 3000)
  const simulator = cartSimulator({ brokers })
  const timer = setInterval(() => {
    const cart = randomCart()
    simulator.publish(cart).then(
      (eventId) => console.log(`[cart] ${cart.cartId} checked out (event ${eventId})`),
      (thrown: unknown) => console.error("[cart] publish failed", thrown),
    )
  }, intervalMillis)
  const shutDown = (signal: NodeJS.Signals): void => {
    console.log(`[cart] ${signal}: shutting down`)
    clearInterval(timer)
    simulator.close().then(() => process.exit(0), () => process.exit(1))
  }
  process.once("SIGTERM", shutDown)
  process.once("SIGINT", shutDown)
  console.log(`[cart] publishing to ${cartTopic} on ${brokers.join(",")} every ${intervalMillis} ms`)
}
