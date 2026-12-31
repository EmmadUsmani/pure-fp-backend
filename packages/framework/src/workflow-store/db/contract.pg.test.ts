import { describe } from "vitest"
import { dbWorkflowStore } from "./index.ts"
import { workflowStoreContract } from "../../testing/workflowStoreContract.ts"
import { storedWorkflowData, useWorkflowDatabase } from "../../testing/db.ts"

const database = useWorkflowDatabase()

describe("dbWorkflowStore", () => {
  workflowStoreContract((options) => ({
    store: dbWorkflowStore(database, options),
    stored: () => storedWorkflowData(database),
  }))
})
