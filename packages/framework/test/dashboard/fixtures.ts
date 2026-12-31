import { memoryWorkflowStore, type MemoryWorkflowStore } from "../../src/workflow-store/memory/index.ts"
import { awaitAny, call, defineRequest, defineWorkflow, Now, ok, type Workflow } from "../../src/core/index.ts"
import { dashboardRoutes, localOrBearerToken, type DashboardOptions } from "../../src/dashboard/index.ts"
import { createWorker, handler } from "../../src/runtime/index.ts"

export const Charge = defineRequest<{ readonly amount: number; readonly card: string }, never, string>()("test/Charge")

/** Charges, then parks until `approve` arrives. */
export const checkout = defineWorkflow({ name: "checkout" }, function* (input: { readonly amount: number }) {
  yield* call(Charge.make({ amount: input.amount, card: "card-secret-4242" }))
  const approval = yield* awaitAny(["approve"])
  return approval.ok ? "approved" : approval.error.tag
})

export const cleanup = defineWorkflow({ name: "cleanup" }, function* () {
  const now = yield* call(Now.make())
  return now.ok ? now.value.epochMillis : 0
})

export const workflows: readonly Workflow[] = [checkout, cleanup]

export const startMillis = Date.UTC(2026, 11, 21, 9, 0, 0)

/**
 * A store with instances in every state, each updated a minute after the one before:
 * `order-1` completed, `order-2` parked on `approve`, `order-2/3` its child, `order-bad` failed because the code
 * no longer matches its history, `legacy-1` failed because no code was registered for it (the way a durable runtime records that), `order-lease` running and leased.
 */
export const populatedStore = async (): Promise<MemoryWorkflowStore> => {
  const clock = { now: startMillis }
  const store = memoryWorkflowStore({ now: () => clock.now })
  const minute = () => {
    clock.now += 60_000
  }
  const worker = createWorker({
    workflows,
    store,
    handlers: handler(Charge, async ({ amount }) => ok(`charge:${amount}`)),
    clock: () => clock.now,
    leaseMillis: 30_000,
  })

  await store.create({ id: "order-1", name: "checkout", version: 1, input: { amount: 10 } })
  await worker.runOnce()
  await store.deliverSignal("order-1", "approve", "yes")
  minute()
  await worker.runOnce()

  minute()
  await store.create({ id: "order-2", name: "checkout", version: 1, input: { amount: 20 } })
  await worker.runOnce()

  minute()
  await store.create({ id: "order-2/3", name: "cleanup", version: 1, input: null, parentId: "order-2" })
  await worker.runOnce()

  minute()
  await store.create({ id: "order-bad", name: "checkout", version: 1, input: { amount: 30 } })
  await store.append("order-bad", { path: "0", request: { type: "test/Refund", payload: { card: "card-secret-9999" } }, result: ok("refunded") }, 0)
  await worker.runOnce()

  minute()
  await store.create({ id: "legacy-1", name: "retired", version: 1, input: null })
  await store.setStatus("legacy-1", { status: "failed", error: "unknown workflow retired" })

  minute()
  await store.create({ id: "order-lease", name: "checkout", version: 1, input: { amount: 40 } })
  await store.claim("worker-7", clock.now, 60_000, 1)
  return store
}

export const nowMillis = startMillis + 6 * 60_000 + 10_000

export const dashboardOver = (store: MemoryWorkflowStore, options: Partial<DashboardOptions> = {}) =>
  dashboardRoutes({ store, workflows, authorize: localOrBearerToken("s3cret"), now: () => nowMillis, ...options })

/** A request from `remoteAddress`, which is this machine unless said otherwise; `undefined` is a request with no socket. */
export const get = (
  routes: ReturnType<typeof dashboardRoutes>,
  path: string,
  options: { readonly remoteAddress?: string | undefined; readonly headers?: Record<string, string> } = {},
) =>
  routes.handle(
    new Request(`http://dashboard.test${path}`, options.headers === undefined ? {} : { headers: options.headers }),
    "remoteAddress" in options ? options.remoteAddress : "127.0.0.1",
  )

export const textOf = async (response: Response | undefined): Promise<string> => {
  if (response === undefined) throw new Error("the dashboard did not answer")
  return response.text()
}
