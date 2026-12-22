import { describe } from "vitest"
import { pgWorkflowStore } from "@pure-fp-backend/framework/adapters/pg"
import { schedulerSuite } from "../../../packages/framework/test/runtime/schedulerSuite.ts"
import { useWorkflowDatabase } from "../workflowStore/support.ts"

const database = useWorkflowDatabase()

describe("scheduler over the Postgres store", () => {
  schedulerSuite(() => pgWorkflowStore(database))
})
