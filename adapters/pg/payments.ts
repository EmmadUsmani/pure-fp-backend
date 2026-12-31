import { randomUUID } from "node:crypto"
import { err, ok } from "@pure-fp-backend/framework"
import { and, eq, isNull, sql } from "drizzle-orm"
import { combineHandlers, handler, idFromKey, type Handlers } from "@pure-fp-backend/framework/runtime"
import { dbHandler } from "@pure-fp-backend/framework/dedup"
import { query, type Database, type Tx } from "@pure-fp-backend/framework/db"
import { ChargeId } from "../../core/brand.ts"
import { CapturePayment, RefundPayment, VoidAuthorization } from "../../core/payments/index.ts"
import { captureCall, refundCall, voidCall } from "../payments/client.ts"
import { paymentCharges, paymentVoids } from "./schema/index.ts"

/** The fake provider refuses authorizations like this one; every other authorization is approved. */
const declinedPrefix = "decline"

/** Derived from the call's idempotency key, so a retried capture would name the same charge; a call without one gets a fresh id. */
const newChargeId = (idempotencyKey: string | undefined): ChargeId =>
  chargeIdOf(`charge-${idempotencyKey === undefined ? randomUUID() : idFromKey(idempotencyKey)}`)

const chargeIdOf = (raw: string): ChargeId => {
  const chargeId = ChargeId(raw)
  if (!chargeId.ok) throw new Error("a charge id is never empty")
  return chargeId.value
}

/** `payment_charges.idempotency_key` is unique and not null: a charge made without a key gets a key of its own, which no call can repeat. */
const storedKey = (idempotencyKey: string | undefined, chargeId: ChargeId): string => idempotencyKey ?? `unkeyed/${chargeId}`

/**
 * Captures and voids of one authorization run one at a time, so a void never misses a capture that is committing
 * and a capture never lands after the void that should have refunded it. The lock is held until the transaction ends.
 */
const lockAuthorization = (tx: Tx, authorizationId: string) =>
  tx.rows(
    query
      .select({ locked: sql<string>`pg_advisory_xact_lock(hashtext(${authorizationId}))::text` })
      .from(sql`(select 1) as single_row`),
  )

/**
 * A fake payment provider whose memory is the database, so it survives restarts and is shared by every worker.
 * Behaves like `memoryPaymentProvider`: a real payment API sits outside our database, so a capture is deduplicated
 * only by the idempotency key in the provider call (the `payment_charges` row), never by the framework's
 * `processed_requests`. A capture repeated with the same key returns the first charge, one called without a key
 * always charges, and voiding an authorization refunds its charges once and makes later captures of it fail.
 * It declines no capture unless the authorization id starts with `decline`.
 */
export const pgPaymentProvider = (database: Database): Handlers =>
  combineHandlers(
    handler(CapturePayment, (payload, context) =>
      database.transaction(async (tx) => {
        const { orderId, authorizationId, amountCents, idempotencyKey } = captureCall(payload, context)
        await lockAuthorization(tx, authorizationId)
        const [earlier] =
          idempotencyKey === undefined
            ? []
            : await tx.rows(
                query.select({ chargeId: paymentCharges.chargeId }).from(paymentCharges).where(eq(paymentCharges.idempotencyKey, idempotencyKey)),
              )
        if (earlier !== undefined) return ok({ chargeId: chargeIdOf(earlier.chargeId) })
        const [voided] = await tx.rows(
          query.select({ authorizationId: paymentVoids.authorizationId }).from(paymentVoids).where(eq(paymentVoids.authorizationId, authorizationId)),
        )
        if (voided !== undefined || authorizationId.startsWith(declinedPrefix)) return err({ tag: "PaymentDeclined" })
        const chargeId = newChargeId(idempotencyKey)
        await tx.execute(
          query.insert(paymentCharges).values({ chargeId, authorizationId, orderId, amountCents, idempotencyKey: storedKey(idempotencyKey, chargeId) }),
        )
        return ok({ chargeId })
      }),
    ),
    dbHandler(RefundPayment, database, async (payload, tx) => {
      const { chargeId } = refundCall(payload)
      await tx.execute(
        query.update(paymentCharges).set({ refundedAt: sql`now()` }).where(and(eq(paymentCharges.chargeId, chargeId), isNull(paymentCharges.refundedAt))),
      )
      return ok(undefined)
    }),
    dbHandler(VoidAuthorization, database, async (payload, tx) => {
      const { authorizationId } = voidCall(payload)
      await lockAuthorization(tx, authorizationId)
      await tx.execute(query.insert(paymentVoids).values({ authorizationId }).onConflictDoNothing())
      await tx.execute(
        query
          .update(paymentCharges)
          .set({ refundedAt: sql`now()` })
          .where(and(eq(paymentCharges.authorizationId, authorizationId), isNull(paymentCharges.refundedAt))),
      )
      return ok(undefined)
    }),
  )
