import { stepKey, type PayloadOf, type RequestDefinition } from "@pure-fp-backend/framework"
import { describe, expect, it } from "vitest"
import { pgMaintenance, pgPaymentProvider } from "../../../adapters/pg/index.ts"
import { processedRequests } from "@pure-fp-backend/framework/dedup"
import { query, createDatabase } from "@pure-fp-backend/framework/db"
import type { Handler, HandlerContext } from "@pure-fp-backend/framework/runtime"
import type { ReservedHold } from "../../../core/inventory/index.ts"
import { CleanupProcessedRequests } from "../../../core/maintenance/index.ts"
import { CapturePayment, RefundPayment, VoidAuthorization } from "../../../core/payments/index.ts"
import { cents, chargeId, o1 } from "../../core/orders/fixtures.ts"
import { chargeRows, databaseUrl, useAppDatabase } from "./support.ts"

const database = useAppDatabase()
const provider = pgPaymentProvider(database)

const contextAt = (path: string): HandlerContext => ({
  workflowId: "wf",
  path,
  idempotencyKey: stepKey("wf", path),
  signal: new AbortController().signal,
})

const call = <Type extends string, Payload, E, A>(
  handlers: Record<string, unknown>,
  definition: RequestDefinition<Type, Payload, E, A>,
  payload: Payload,
  path = "0",
) => (handlers[definition.type] as Handler<Payload, E, A>)(payload, contextAt(path))

const hold = { holdId: "o-1:sku-a", orderId: o1, quantity: 1, sku: "sku-a" } as unknown as ReservedHold
const capturePayload = (authorizationId: string): PayloadOf<ReturnType<typeof CapturePayment.make>> => ({
  orderId: o1,
  authorizationId,
  amountCents: cents(1250),
  holds: [hold],
})

describe("pgPaymentProvider", () => {
  it("implements every payment request", () => {
    expect(Object.keys(provider).sort()).toEqual(["payments/Capture", "payments/Refund", "payments/VoidAuthorization"])
  })

  it("captures any authorization and records the charge", async () => {
    const captured = await call(provider, CapturePayment, capturePayload("auth-1"), "4")
    expect(captured).toMatchObject({ ok: true, value: { chargeId: expect.stringMatching(/^charge-/) as string } })
    expect(await chargeRows(database)).toEqual([
      { chargeId: captured.ok && captured.value.chargeId, authorizationId: "auth-1", orderId: o1, amountCents: 1250, refundedAt: null, idempotencyKey: "wf/4" },
    ])
  })

  it("dedups by idempotency key, also across a restart: the same key returns the first charge and charges once", async () => {
    const first = await call(provider, CapturePayment, capturePayload("auth-1"), "4")
    const restarted = createDatabase({ url: databaseUrl })
    try {
      const again = await call(pgPaymentProvider(restarted), CapturePayment, capturePayload("auth-1"), "4")
      expect(again).toEqual(first)
    } finally {
      await restarted.close()
    }
    expect(await chargeRows(database)).toHaveLength(1)
  })

  it("charges once per key when the same capture arrives concurrently", async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => call(provider, CapturePayment, capturePayload("auth-1"), "4")))
    expect(new Set(results.map((result) => (result.ok ? result.value.chargeId : "declined"))).size).toBe(1)
    expect(await chargeRows(database)).toHaveLength(1)
  })

  it("a different key is a different charge", async () => {
    await call(provider, CapturePayment, capturePayload("auth-1"), "4")
    await call(provider, CapturePayment, capturePayload("auth-1"), "9")
    expect(await chargeRows(database)).toHaveLength(2)
  })

  it("declines an authorization whose id starts with decline, and keeps no charge", async () => {
    expect(await call(provider, CapturePayment, capturePayload("decline-7"))).toEqual({ ok: false, error: { tag: "PaymentDeclined" } })
    expect(await chargeRows(database)).toEqual([])
  })

  it("a refund marks the charge refunded once; refunding again changes nothing", async () => {
    const captured = await call(provider, CapturePayment, capturePayload("auth-1"))
    if (!captured.ok) throw new Error("capture failed")
    expect(await call(provider, RefundPayment, { chargeId: captured.value.chargeId }, "1")).toEqual({ ok: true, value: undefined })
    const [refunded] = await chargeRows(database)
    expect(refunded?.refundedAt).toBeInstanceOf(Date)
    await call(provider, RefundPayment, { chargeId: captured.value.chargeId }, "2")
    expect((await chargeRows(database))[0]?.refundedAt).toEqual(refunded?.refundedAt)
  })

  it("refunding a charge that never existed succeeds", async () => {
    expect(await call(provider, RefundPayment, { chargeId: chargeId("charge-nope") })).toEqual({ ok: true, value: undefined })
  })

  it("voiding refunds every charge of the authorization, leaves other authorizations alone, and is idempotent", async () => {
    await call(provider, CapturePayment, capturePayload("auth-1"), "1")
    await call(provider, CapturePayment, capturePayload("auth-1"), "2")
    await call(provider, CapturePayment, capturePayload("auth-2"), "3")

    expect(await call(provider, VoidAuthorization, { authorizationId: "auth-1" }, "7")).toEqual({ ok: true, value: undefined })
    expect(await call(provider, VoidAuthorization, { authorizationId: "auth-1" }, "8")).toEqual({ ok: true, value: undefined })

    const rows = await chargeRows(database)
    expect(rows.filter((row) => row.authorizationId === "auth-1").every((row) => row.refundedAt !== null)).toBe(true)
    expect(rows.filter((row) => row.authorizationId === "auth-2").every((row) => row.refundedAt === null)).toBe(true)
  })

  it("voiding an authorization that was never used succeeds", async () => {
    expect(await call(provider, VoidAuthorization, { authorizationId: "auth-unused" })).toEqual({ ok: true, value: undefined })
  })

  it("after a void, capturing the authorization is declined", async () => {
    await call(provider, VoidAuthorization, { authorizationId: "auth-1" }, "1")
    expect(await call(provider, CapturePayment, capturePayload("auth-1"), "2")).toEqual({ ok: false, error: { tag: "PaymentDeclined" } })
    expect(await chargeRows(database)).toEqual([])
  })

  it("a void racing a capture never leaves an unrefunded charge on a voided authorization", async () => {
    for (const round of Array.from({ length: 10 }, (_unused, index) => index)) {
      const authorizationId = `auth-race-${round}`
      await Promise.all([
        call(provider, CapturePayment, capturePayload(authorizationId), `c${round}`),
        call(provider, VoidAuthorization, { authorizationId }, `v${round}`),
      ])
    }
    const rows = await chargeRows(database)
    expect(rows.filter((row) => row.refundedAt === null)).toEqual([])
  })
})

describe("pgMaintenance", () => {
  const handlers = pgMaintenance(database)

  it("deletes the dedup rows created before the cutoff and reports how many", async () => {
    await call(provider, VoidAuthorization, { authorizationId: "auth-1" })
    const cutoff = Date.now() + 60_000
    expect(await call(handlers, CleanupProcessedRequests, { olderThanEpochMillis: Date.now() - 60_000 })).toEqual({ ok: true, value: 0 })
    expect(await call(handlers, CleanupProcessedRequests, { olderThanEpochMillis: cutoff })).toEqual({ ok: true, value: 1 })
    expect(await database.transaction((tx) => tx.rows(query.select().from(processedRequests)))).toEqual([])
  })
})

