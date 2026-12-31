import { describe, expect, it } from "vitest"
import { memoryCustomerStore } from "../../../../examples/codegen-demo/customer/memoryStore.ts"
import { LoadCustomer, SaveCustomer } from "../../../../examples/codegen-demo/customer/requests.ts"
import { invoker } from "../testing/index.ts"
import { ada, customerStoreContract } from "./customerStoreContract.fixtures.ts"

describe("the generated memory store", () => {
  customerStoreContract(() => {
    const store = memoryCustomerStore()
    return { handlers: store.handlers, events: async () => store.savedEvents() }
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
