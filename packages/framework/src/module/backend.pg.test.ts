import { count, eq } from "drizzle-orm"
import { describe, expect, it } from "vitest"
import { call, defineRequest, defineWorkflow, inspectWorkflow, ok } from "../core/index.pure.ts"
import { query } from "../db/index.ts"
import { handler, runEphemeral } from "../runtime/index.ts"
import { useWorkflowDatabase } from "../testing/db.ts"
import { instances } from "../workflow-store/db/index.ts"
import { createBackend } from "./backend.ts"
import { dbDriver } from "./driver.ts"
import { defineModule } from "./module.ts"

const database = useWorkflowDatabase()

const CountInstances = defineRequest<{ readonly name: string }, never, number>()("test/CountInstances")

const countInstances = defineWorkflow({ name: "countInstances" }, (input: { readonly name: string }) =>
  call(CountInstances.make(input)),
)

const counters = defineModule({
  name: "counters",
  workflows: [countInstances],
  handlers: {
    db: ({ database }) =>
      handler(CountInstances, async ({ name }) => {
        const [row] = await database.transaction((tx) =>
          tx.rows(query.select({ total: count() }).from(instances).where(eq(instances.name, name))),
        )
        return ok(Number(row?.total ?? 0))
      }),
  },
})

describe("a db backend", () => {
  it("runs a module's workflow on its db handlers, and inspects instances of its Postgres store", async () => {
    const backend = createBackend({ modules: [counters], driver: dbDriver({ database }) })
    await backend.workflowStore.create({ id: "w1", name: "nightly", version: 1, input: {} })

    const counted = await runEphemeral(countInstances, { name: "nightly" }, { handlers: backend.handlers })
    const inspected = await runEphemeral(inspectWorkflow, { workflowId: "w1" }, { handlers: backend.handlers })

    expect(counted.ok && counted.output).toEqual(ok(1))
    expect(inspected.ok && inspected.output).toMatchObject(ok({ workflowId: "w1", name: "nightly", historyLength: 0 }))
  })
})
