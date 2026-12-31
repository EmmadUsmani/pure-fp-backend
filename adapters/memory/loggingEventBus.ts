import type { EventBus } from "@pure-fp-backend/framework/outbox"

/** A bus that only logs each event it is given: where the relay publishes until a broker is wired in. */
export const loggingEventBus = (log: (message: string) => void = console.log): EventBus => ({
  publish: async ({ id, type, aggregatetype, aggregateid }) => {
    log(`published ${type} for ${aggregatetype} ${aggregateid} (event ${id})`)
  },
})
