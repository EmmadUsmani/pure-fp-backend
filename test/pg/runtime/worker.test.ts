import { describe } from "vitest"
import { pgWorkflowStore } from "@pure-fp-backend/framework/adapters/pg"
import { workerSuite } from "../../../packages/framework/test/runtime/workerSuite.ts"
import { useWorkflowDatabase } from "../workflowStore/support.ts"

const database = useWorkflowDatabase()

describe("worker over the Postgres store", () => {
  workerSuite(() => pgWorkflowStore(database))
})
