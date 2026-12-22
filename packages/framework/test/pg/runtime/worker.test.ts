import { describe } from "vitest"
import { pgWorkflowStore } from "../../../src/adapters/pg/index.ts"
import { workerSuite } from "../../runtime/workerSuite.ts"
import { useWorkflowDatabase } from "../../../src/testing/pg.ts"

const database = useWorkflowDatabase()

describe("worker over the Postgres store", () => {
  workerSuite(() => pgWorkflowStore(database))
})
