import { describe } from "vitest"
import { pgWorkflowStore } from "../../../adapters/pg/index.ts"
import { workerSuite } from "../../app/runtime/workerSuite.ts"
import { useWorkflowDatabase } from "../workflowStore/support.ts"

const database = useWorkflowDatabase()

describe("worker over the Postgres store", () => {
  workerSuite(() => pgWorkflowStore(database))
})
