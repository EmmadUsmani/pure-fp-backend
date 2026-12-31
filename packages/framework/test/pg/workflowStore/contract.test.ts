import { describe } from "vitest"
import { dbWorkflowStore } from "../../../src/workflow-store/db/index.ts"
import { workflowStoreContract } from "../../../src/testing/workflowStoreContract.ts"
import { storedWorkflowData, useWorkflowDatabase } from "../../../src/testing/db.ts"

const database = useWorkflowDatabase()

describe("dbWorkflowStore", () => {
  workflowStoreContract((options) => ({
    store: dbWorkflowStore(database, options),
    stored: () => storedWorkflowData(database),
  }))
})
