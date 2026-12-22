import { beforeEach, describe, expect, it } from "vitest"
import type { Customer, CustomerEvent } from "../../../../examples/codegen-demo/customer/domain.ts"
import { LoadCustomer, SaveCustomer } from "../../../../examples/codegen-demo/customer/requests.ts"
import type { Handlers } from "../../src/runtime/index.ts"
import { invoker } from "../../src/testing/index.ts"

/** A customer store under test, plus a way to read back every event it was asked to record, oldest first. */
export type CustomerStoreHarness = {
  readonly handlers: Handlers
  events(): Promise<readonly CustomerEvent[]>
}

export const ada: Customer = {
  id: "c-1",
  name: "Ada",
  email: "ada@example.com",
  tier: "standard",
  loyaltyPoints: 0,
  marketingOptIn: false,
  notes: null,
  tags: ["early"],
  preferences: { theme: "dark" },
  signedUpAt: "2026-01-02T03:04:05.000Z",
}
const upgraded: Customer = { ...ada, tier: "gold", loyaltyPoints: 100, notes: "asked for a callback", preferences: null }
const renamed: Customer = { ...upgraded, name: "Ada L.", tags: [] }

const signedUp: CustomerEvent = { type: "CustomerSignedUp" }
const upgradedEvent: CustomerEvent = { type: "CustomerUpgraded" }
const renamedEvent: CustomerEvent = { type: "CustomerRenamed" }

/** The behaviour every implementation of `customers/Load` and `customers/Save` must have, as `orderStoreContract` states it for orders. */
export const customerStoreContract = (makeStore: () => Promise<CustomerStoreHarness> | CustomerStoreHarness): void => {
  const setup = {} as { store: CustomerStoreHarness; call: ReturnType<typeof invoker> }
  beforeEach(async () => {
    setup.store = await makeStore()
    setup.call = invoker(setup.store.handlers)
  })

  const load = (id = ada.id) => setup.call(LoadCustomer, { id })
  const save = (customer: Customer, expectedVersion: number, events: readonly CustomerEvent[] = []) =>
    setup.call(SaveCustomer, { customer, expectedVersion, events })

  describe("customer store contract", () => {
    it("implements both customer requests", () => {
      expect(Object.keys(setup.store.handlers).sort()).toEqual(["customers/Load", "customers/Save"])
    })

    it("loads an absent customer as undefined at version 0", async () => {
      expect(await load()).toEqual({ ok: true, value: { customer: undefined, version: 0 } })
    })

    it("saves a new customer at version 1 and loads it back exactly as it was saved", async () => {
      expect(await save(ada, 0, [signedUp])).toEqual({ ok: true, value: { version: 1 } })
      expect(await load()).toEqual({ ok: true, value: { customer: ada, version: 1 } })
    })

    it("bumps the version on each save and loads the latest state", async () => {
      await save(ada, 0, [signedUp])
      expect(await save(upgraded, 1, [upgradedEvent])).toEqual({ ok: true, value: { version: 2 } })
      expect(await save(renamed, 2, [renamedEvent])).toEqual({ ok: true, value: { version: 3 } })
      expect(await load()).toEqual({ ok: true, value: { customer: renamed, version: 3 } })
    })

    it("rejects a stale version and stores nothing", async () => {
      await save(ada, 0, [signedUp])
      expect(await save(upgraded, 0, [upgradedEvent])).toEqual({
        ok: false,
        error: { tag: "VersionConflict", expected: 0, actual: 1 },
      })
      expect(await load()).toEqual({ ok: true, value: { customer: ada, version: 1 } })
      expect(await setup.store.events()).toEqual([signedUp])
    })

    it("rejects an expected version that is ahead of the stored one", async () => {
      await save(ada, 0, [signedUp])
      expect(await save(upgraded, 5, [upgradedEvent])).toEqual({
        ok: false,
        error: { tag: "VersionConflict", expected: 5, actual: 1 },
      })
    })

    it("rejects an update of a customer that does not exist, reporting version 0", async () => {
      expect(await save(ada, 1, [signedUp])).toEqual({
        ok: false,
        error: { tag: "VersionConflict", expected: 1, actual: 0 },
      })
      expect(await load()).toEqual({ ok: true, value: { customer: undefined, version: 0 } })
      expect(await setup.store.events()).toEqual([])
    })

    it("lets exactly one of two saves from the same version win", async () => {
      await save(ada, 0, [signedUp])
      const first = await save(upgraded, 1, [upgradedEvent])
      const second = await save(renamed, 1, [renamedEvent])
      expect([first.ok, second.ok]).toEqual([true, false])
      expect(await load()).toEqual({ ok: true, value: { customer: upgraded, version: 2 } })
    })

    it("keeps customers independent", async () => {
      await save(ada, 0, [signedUp])
      const other = { ...ada, id: "c-2" }
      expect(await save(other, 0)).toEqual({ ok: true, value: { version: 1 } })
      expect(await load(other.id)).toEqual({ ok: true, value: { customer: other, version: 1 } })
      expect(await load()).toEqual({ ok: true, value: { customer: ada, version: 1 } })
    })

    it("records saved events in order, across saves and within one save", async () => {
      await save(ada, 0, [signedUp])
      await save(upgraded, 1, [upgradedEvent, renamedEvent])
      expect(await setup.store.events()).toEqual([signedUp, upgradedEvent, renamedEvent])
    })

    it("records nothing for a save without events", async () => {
      await save(ada, 0)
      expect(await setup.store.events()).toEqual([])
    })
  })
}
