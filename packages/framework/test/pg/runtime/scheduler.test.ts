import { describe } from "vitest"
import { dbWorkflowStore } from "../../../src/workflow-store/db/index.ts"
import { schedulerSuite } from "../../runtime/schedulerSuite.ts"
import { useWorkflowDatabase } from "../../../src/testing/db.ts"

const database = useWorkflowDatabase()

describe("scheduler over the Postgres store", () => {
  schedulerSuite(() => dbWorkflowStore(database))
})
