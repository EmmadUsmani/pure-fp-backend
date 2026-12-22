import { describe } from "vitest"
import { pgWorkflowStore } from "@pure-fp-backend/framework/adapters/pg"
import { workflowStoreContract } from "../../contract/workflowStoreContract.ts"
import { storedWorkflowData, useWorkflowDatabase } from "./support.ts"

const database = useWorkflowDatabase()

describe("pgWorkflowStore", () => {
  workflowStoreContract((options) => ({
    store: pgWorkflowStore(database, options),
    stored: () => storedWorkflowData(database),
  }))
})
