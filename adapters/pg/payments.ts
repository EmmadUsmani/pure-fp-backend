import { and, eq, isNull, sql } from "drizzle-orm"
import { combineHandlers, type Handlers } from "../../app/runtime/handler.ts"
import { idFromKey } from "../../app/runtime/builtins.ts"
import { dbHandler, query, type Database, type Tx } from "../../app/db/index.ts"
import { ChargeId } from "../../core/brand.ts"
import { CapturePayment, RefundPayment, VoidAuthorization } from "../../core/payments/index.ts"
import { err, ok } from "../../core/result.ts"
import { paymentCharges, paymentVoids } from "./schema/index.ts"

/** The fake provider refuses authorizations like this one; every other authorization is approved. */
const declinedPrefix = "decline"

/** Derived from the step's idempotency key, so a retried capture would name the same charge. */
const newChargeId = (idempotencyKey: string): ChargeId => {
  const chargeId = ChargeId(`charge-${idFromKey(idempotencyKey)}`)
  if (!chargeId.ok) throw new Error("a generated charge id is never empty")
  return chargeId.value
}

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
 * Behaves like `memoryPaymentProvider`: a capture repeated with the same idempotency key returns the first charge,
 * and voiding an authorization refunds its charges once and makes later captures of it fail. It declines no
 * capture unless the authorization id starts with `decline`. Every call runs through `dbHandler`.
 */
export const pgPaymentProvider = (database: Database): Handlers =>
  combineHandlers(
    dbHandler(CapturePayment, database, async ({ orderId, authorizationId, amountCents }, tx, { idempotencyKey }) => {
      await lockAuthorization(tx, authorizationId)
      const [voided] = await tx.rows(
        query.select({ authorizationId: paymentVoids.authorizationId }).from(paymentVoids).where(eq(paymentVoids.authorizationId, authorizationId)),
      )
      if (voided !== undefined || authorizationId.startsWith(declinedPrefix)) return err({ tag: "PaymentDeclined" })
      const chargeId = newChargeId(idempotencyKey)
      await tx.execute(
        query.insert(paymentCharges).values({ chargeId, authorizationId, orderId, amountCents, idempotencyKey }),
      )
      return ok({ chargeId })
    }),
    dbHandler(RefundPayment, database, async ({ chargeId }, tx) => {
      await tx.execute(
        query.update(paymentCharges).set({ refundedAt: sql`now()` }).where(and(eq(paymentCharges.chargeId, chargeId), isNull(paymentCharges.refundedAt))),
      )
      return ok(undefined)
    }),
    dbHandler(VoidAuthorization, database, async ({ authorizationId }, tx) => {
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
