import { describe } from "vitest"
import { memoryWorkflowStore } from "../../../adapters/memory/index.ts"
import { workerSuite } from "./workerSuite.ts"

describe("worker over the memory store", () => {
  workerSuite(() => memoryWorkflowStore())
})
