import type { Emitter } from "./context.ts"

export const emitModule: Emitter = ({ header, names }) => {
  const { pascal, camel } = names
  return `${header}

import { defineModule } from "@pure-fp-backend/framework/module"
import { db${pascal}Store } from "./db.ts"
import { memory${pascal}Store } from "./memory.ts"

// Workflows, schedules, routes, tools and consumers are yours to add here: the generator writes only the handlers.
export const ${camel}Module = defineModule({
  name: "${camel}",
  handlers: { memory: () => memory${pascal}Store().handlers, db: ({ database }) => db${pascal}Store(database) },
})
`
}
