import { describe } from "vitest"
import { memoryWorkflowStore } from "../workflow-store/memory/index.ts"
import { schedulerSuite } from "./schedulerSuite.fixtures.ts"

describe("scheduler over the memory store", () => {
  schedulerSuite(() => memoryWorkflowStore())
})
