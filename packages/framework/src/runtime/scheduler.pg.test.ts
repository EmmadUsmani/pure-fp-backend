import { describe } from "vitest"
import { dbWorkflowStore } from "../workflow-store/db/index.ts"
import { schedulerSuite } from "./schedulerSuite.fixtures.ts"
import { useWorkflowDatabase } from "../testing/db.ts"

const database = useWorkflowDatabase()

describe("scheduler over the Postgres store", () => {
  schedulerSuite(() => dbWorkflowStore(database))
})
