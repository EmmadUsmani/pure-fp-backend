import { describe } from "vitest"
import { dbWorkflowStore } from "../../../src/workflow-store/db/index.ts"
import { workerSuite } from "../../runtime/workerSuite.ts"
import { useWorkflowDatabase } from "../../../src/testing/db.ts"

const database = useWorkflowDatabase()

describe("worker over the Postgres store", () => {
  workerSuite(() => dbWorkflowStore(database))
})
