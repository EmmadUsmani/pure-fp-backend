import { describe } from "vitest"
import { memoryWorkflowStore } from "./index.ts"
import { workflowStoreContract } from "../../testing/workflowStoreContract.ts"

describe("memoryWorkflowStore", () => {
  workflowStoreContract((options) => {
    const store = memoryWorkflowStore(options)
    return { store, stored: async () => JSON.stringify(store.stored()) }
  })
})
