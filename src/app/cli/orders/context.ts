import type { Handlers } from "@pure-fp-backend/framework/runtime"

/** What an orders command needs: the adapters to run the workflows against and where to print. */
export type OrdersContext = {
  readonly handlers: Handlers
  readonly out: (line: string) => void
}

/** 0 done, 1 the request could not be done (not found, refused by the domain, a crash), 2 bad usage. */
export type OrdersExitCode = 0 | 1 | 2
