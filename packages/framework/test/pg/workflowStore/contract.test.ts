import { describe } from "vitest"
import { pgWorkflowStore } from "../../../src/adapters/pg/index.ts"
import { workflowStoreContract } from "../../../src/testing/workflowStoreContract.ts"
import { storedWorkflowData, useWorkflowDatabase } from "../../../src/testing/pg.ts"

const database = useWorkflowDatabase()

describe("pgWorkflowStore", () => {
  workflowStoreContract((options) => ({
    store: pgWorkflowStore(database, options),
    stored: () => storedWorkflowData(database),
  }))
})
