import { describe, expect, it } from "vitest"
import { memoryWorkflowStore } from "../../../adapters/memory/index.ts"
import { aesGcmCodec } from "../../../app/runtime/codec.ts"
import { ok } from "../../../core/result.ts"
import type { HistoryEntry } from "../../../core/workflow/index.ts"

// What every WorkflowStore must do is in test/contract/workflowStoreContract.ts; this is what only the memory store has.

const newInstance = { id: "wf-1", name: "demo", version: 1, input: { n: 1 } }
const entry = (path: string): HistoryEntry => ({ path, request: { type: "test/Step", payload: path }, result: ok(path) })

describe("memoryWorkflowStore test hooks", () => {
  it("failNextAppend rejects exactly one append and records nothing", async () => {
    const store = memoryWorkflowStore()
    await store.create(newInstance)
    store.failNextAppend()
    await expect(store.append("wf-1", entry("0"), 0)).rejects.toThrow("simulated crash")
    expect((await store.load("wf-1"))?.history).toEqual([])
    expect(await store.append("wf-1", entry("0"), 0)).toEqual(ok(undefined))
  })

  it("archivedHistory returns what each earlier run recorded", async () => {
    const store = memoryWorkflowStore({ codec: aesGcmCodec(Buffer.alloc(32, 1)) })
    await store.create(newInstance)
    await store.append("wf-1", entry("0"), 0)
    await store.continueAsNew("wf-1", { input: null, version: 1 })
    await store.append("wf-1", entry("a"), 0)
    await store.append("wf-1", entry("b"), 1)
    await store.continueAsNew("wf-1", { input: null, version: 1 })

    expect(store.archivedHistory("wf-1", 1)).toEqual([entry("0")])
    expect(store.archivedHistory("wf-1", 2)).toEqual([entry("a"), entry("b")])
    expect(store.archivedHistory("wf-1", 3)).toBeUndefined()
    expect(store.archivedHistory("missing", 1)).toBeUndefined()
  })
})
