import { describe } from "vitest"
import { memoryWorkflowStore } from "../../../adapters/memory/index.ts"
import { schedulerSuite } from "./schedulerSuite.ts"

describe("scheduler over the memory store", () => {
  schedulerSuite(() => memoryWorkflowStore())
})
