import { describe, expect, it } from "vitest"
import { memoryCustomerStore } from "../../../../examples/codegen-demo/customer/memory.ts"
import { LoadCustomer, SaveCustomer } from "../../../../examples/codegen-demo/customer/requests.pure.ts"
import { articleModule } from "../../../../examples/codegen-demo/article/index.ts"
import { customerModule } from "../../../../examples/codegen-demo/customer/index.ts"
import { createBackend, memoryDriver } from "../module/index.ts"
import { invoker } from "../testing/index.ts"
import { ada, customerStoreContract } from "./customerStoreContract.fixtures.ts"

describe("the generated memory store", () => {
  customerStoreContract(() => {
    const store = memoryCustomerStore()
    return { handlers: store.handlers, events: async () => store.savedEvents() }
  })

  it("is wired into a backend by the generated module manifest", async () => {
    const { handlers } = createBackend({ modules: [customerModule, articleModule], driver: memoryDriver() })
    expect(await invoker(handlers)(LoadCustomer, { id: "c-1" })).toEqual({ ok: true, value: { customer: undefined, version: 0 } })
    expect(Object.keys(handlers)).toEqual(expect.arrayContaining(["customers/Save", "articles/Load", "articles/Save"]))
  })

  it("exposes what it holds and what it was asked to record", async () => {
    const store = memoryCustomerStore()
    const call = invoker(store.handlers)
    await call(SaveCustomer, { customer: ada, expectedVersion: 0, events: [{ type: "CustomerSignedUp" }] })
    expect(store.snapshot()).toEqual(new Map([["c-1", { customer: ada, version: 1 }]]))
    expect(store.savedEvents()).toEqual([{ type: "CustomerSignedUp" }])
    expect(await call(LoadCustomer, { id: "c-1" })).toEqual({ ok: true, value: { customer: ada, version: 1 } })
  })
})
