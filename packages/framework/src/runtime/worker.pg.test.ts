import { describe } from "vitest"
import { dbWorkflowStore } from "../workflow-store/db/index.ts"
import { workerSuite } from "./workerSuite.fixtures.ts"
import { useWorkflowDatabase } from "../testing/db.ts"

const database = useWorkflowDatabase()

describe("worker over the Postgres store", () => {
  workerSuite(() => dbWorkflowStore(database))
})
