import { describe } from "vitest"
import { pgWorkflowStore } from "../../../src/adapters/pg/index.ts"
import { schedulerSuite } from "../../runtime/schedulerSuite.ts"
import { useWorkflowDatabase } from "../../../src/testing/pg.ts"

const database = useWorkflowDatabase()

describe("scheduler over the Postgres store", () => {
  schedulerSuite(() => pgWorkflowStore(database))
})
