import { describe } from "vitest"
import { memoryWorkflowStore } from "../../src/workflow-store/memory/index.ts"
import { workerSuite } from "./workerSuite.ts"

describe("worker over the memory store", () => {
  workerSuite(() => memoryWorkflowStore())
})
