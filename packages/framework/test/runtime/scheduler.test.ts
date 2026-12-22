import { describe } from "vitest"
import { memoryWorkflowStore } from "../../src/adapters/memory/index.ts"
import { schedulerSuite } from "./schedulerSuite.ts"

describe("scheduler over the memory store", () => {
  schedulerSuite(() => memoryWorkflowStore())
})
