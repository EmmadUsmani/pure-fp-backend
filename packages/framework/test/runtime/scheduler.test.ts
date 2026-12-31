import { describe } from "vitest"
import { memoryWorkflowStore } from "../../src/workflow-store/memory/index.ts"
import { schedulerSuite } from "./schedulerSuite.ts"

describe("scheduler over the memory store", () => {
  schedulerSuite(() => memoryWorkflowStore())
})
