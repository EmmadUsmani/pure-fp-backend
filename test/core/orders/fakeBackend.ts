import type { Order } from "../../../core/orders/index.ts"
import { err, ok } from "../../../core/result.ts"
import type { Request } from "../../../core/workflow/index.ts"

export type SaveScript = "ok" | "conflict" | "unavailable"

type Options = {
  readonly orders?: readonly Order[]
  /** What the n-th `orders/Save` does (0-based); a missing entry means "ok". "conflict" runs `onConflict` first. */
  readonly saves?: readonly SaveScript[]
  /** Simulates the concurrent writer that caused a scripted conflict. */
  readonly onConflict?: (store: Map<string, { order: Order; version: number }>) => void
  readonly unavailable?: readonly string[]
}

const unavailable = (request: Request) =>
  err({ tag: "Unavailable", requestType: request.type, detail: "scripted" })

/** Answers workflow requests from an in-memory order table with real version checks. */
export const fakeBackend = (options: Options = {}) => {
  const store = new Map((options.orders ?? []).map((order) => [order.id as string, { order, version: 1 }]))
  const requests: Request[] = []
  let saveCount = 0
  let idCount = 0

  const respond = (request: Request): unknown => {
    requests.push(request)
    if (options.unavailable?.includes(request.type)) return unavailable(request)
    switch (request.type) {
      case "framework/NewId":
        return ok(`order-${++idCount}`)
      case "orders/Load": {
        const stored = store.get((request.payload as { orderId: string }).orderId)
        return ok({ order: stored?.order, version: stored?.version ?? 0 })
      }
      case "orders/Save": {
        const { order, expectedVersion } = request.payload as { order: Order; expectedVersion: number }
        const script = options.saves?.[saveCount++] ?? "ok"
        if (script === "unavailable") return unavailable(request)
        if (script === "conflict") options.onConflict?.(store)
        const actual = store.get(order.id)?.version ?? 0
        if (script === "conflict" && actual === expectedVersion) {
          return err({ tag: "VersionConflict", expected: expectedVersion, actual: actual + 1 })
        }
        if (actual !== expectedVersion) return err({ tag: "VersionConflict", expected: expectedVersion, actual })
        store.set(order.id, { order, version: actual + 1 })
        return ok({ version: actual + 1 })
      }
      case "checkout/Start":
        return ok({ workflowId: `checkout:${(request.payload as { orderId: string }).orderId}` })
      case "checkout/Signal":
        return ok(undefined)
      default:
        return unavailable(request)
    }
  }

  return { respond, store, requests }
}
