import { describe } from "vitest"
import { memoryWorkflowStore } from "@pure-fp-backend/framework/adapters/memory"
import { workflowStoreContract } from "./workflowStoreContract.ts"

describe("memoryWorkflowStore", () => {
  workflowStoreContract((options) => {
    const store = memoryWorkflowStore(options)
    return { store, stored: async () => JSON.stringify(store.stored()) }
  })
})
