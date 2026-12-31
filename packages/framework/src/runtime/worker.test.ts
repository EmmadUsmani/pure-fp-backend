import { describe } from "vitest"
import { memoryWorkflowStore } from "../workflow-store/memory/index.ts"
import { workerSuite } from "./workerSuite.fixtures.ts"

describe("worker over the memory store", () => {
  workerSuite(() => memoryWorkflowStore())
})
