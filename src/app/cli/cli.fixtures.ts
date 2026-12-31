import { drive, type Workflow } from "@pure-fp-backend/framework"
import { memoryWorkflowStore, type MemoryWorkflowStore } from "@pure-fp-backend/framework/workflow-store/memory"
import type { WorkflowStore } from "@pure-fp-backend/framework/runtime"
import { checkout } from "../../modules/checkout/index.pure.ts"
import { workflows } from "./registry.ts"
import type { CliContext } from "@pure-fp-backend/framework/cli"
import { o1, pending, quantity, sku } from "../../modules/orders/orders.fixtures.ts"
import { makeWorld } from "../../modules/checkout/world.fixtures.ts"

export const checkoutId = "checkout-o-1"

/** A real checkout of `o-1` (two lines, three storage-backed steps and a capture) recorded by `drive` against the fake world. */
export const checkoutRun = () => {
  const world = makeWorld({
    orders: [pending],
    stock: [
      { sku: sku("sku-a"), onHand: quantity(5) },
      { sku: sku("sku-b"), onHand: quantity(5) },
    ],
  })
  return { world, ...drive(checkout, { orderId: o1 }, world.respond) }
}

/** Stores a finished run the way the durable runtime would have: created, every step appended, then completed. */
export const seedCompleted = async (
  store: WorkflowStore,
  workflow: Workflow<never, unknown>,
  id: string,
  input: unknown,
  { history, output }: { readonly history: ReturnType<typeof checkoutRun>["history"]; readonly output: unknown },
): Promise<void> => {
  await store.create({ id, name: workflow.name, version: workflow.version, input })
  for (const [length, entry] of history.entries()) await store.append(id, entry, length)
  await store.setStatus(id, { status: "completed", output })
}

export const seededContext = async (
  options: { readonly workflows?: CliContext["workflows"] } = {},
): Promise<{ readonly context: CliContext; readonly store: MemoryWorkflowStore; readonly lines: readonly string[]; readonly text: () => string }> => {
  const store = memoryWorkflowStore()
  await seedCompleted(store, checkout, checkoutId, { orderId: o1 }, checkoutRun())
  const lines: string[] = []
  return {
    store,
    lines,
    text: () => lines.join("\n"),
    context: { store, workflows: options.workflows ?? workflows, out: (line) => void lines.push(line) },
  }
}

/** The index of the first recorded entry of `type`, as `workflow:inspect` numbers it. */
export const indexOfRequest = async (store: WorkflowStore, id: string, type: string): Promise<number> =>
  ((await store.load(id))?.history ?? []).findIndex((entry) => entry.request.type === type)

export const parsed = (text: string): Record<string, unknown> => JSON.parse(text) as Record<string, unknown>
