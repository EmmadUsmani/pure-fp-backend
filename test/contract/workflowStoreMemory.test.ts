import { describe } from "vitest"
import { memoryWorkflowStore } from "../../adapters/memory/index.ts"
import { workflowStoreContract } from "./workflowStoreContract.ts"

describe("memoryWorkflowStore", () => {
  workflowStoreContract((options) => {
    const store = memoryWorkflowStore(options)
    return { store, stored: async () => JSON.stringify(store.stored()) }
  })
})
