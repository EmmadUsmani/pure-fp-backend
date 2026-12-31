import { describe } from "vitest"
import { memoryWorkflowStore } from "../../../src/workflow-store/memory/index.ts"
import { workflowStoreContract } from "../../../src/testing/workflowStoreContract.ts"

describe("memoryWorkflowStore", () => {
  workflowStoreContract((options) => {
    const store = memoryWorkflowStore(options)
    return { store, stored: async () => JSON.stringify(store.stored()) }
  })
})
