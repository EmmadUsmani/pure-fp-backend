import { parseArgs } from "node:util"
import { err, flatMap, map, ok, type InvalidValue, type Result } from "@pure-fp-backend/framework"
import { Schema } from "effect"
import { Cents, OrderId, Quantity, Sku } from "../../../shared/brand.pure.ts"
import type { CancelReason, OrderLine } from "../../../modules/orders/index.pure.ts"
import { CancelReasonSchema } from "../../../modules/orders/index.ts"

export type OrdersCommand =
  | { readonly name: "get"; readonly input: { readonly orderId: OrderId } }
  | { readonly name: "cancel"; readonly input: { readonly orderId: OrderId; readonly reason: CancelReason }; readonly idempotencyKey?: string }
  | { readonly name: "place"; readonly input: { readonly lines: readonly OrderLine[] }; readonly idempotencyKey?: string }

export const usage = [
  "usage: node src/app/cli/ordersMain.ts <command> [options]",
  "",
  "  get <id>",
  "      print an order",
  "  cancel <id> --reason <customer|outOfStock|paymentFailed|paymentTimeout> [--idempotency-key <key>]",
  "      cancel an order that has not shipped",
  "  place --line <sku:quantity:unitPriceCents> [--line ...] [--idempotency-key <key>]",
  "      place an order; a retry with the same --idempotency-key places it once",
  "",
  "Prints JSON. Exit codes: 0 done, 1 the request could not be done (the JSON says why), 2 bad usage.",
  "Environment: DATABASE_URL (Postgres; without it the orders live only for this one process).",
].join("\n")

const isCancelReason = Schema.is(CancelReasonSchema)

const unwrap = <A>(what: string, value: string, result: Result<InvalidValue, A>): Result<string, A> =>
  result.ok ? result : err(`${what} "${value}" is not valid`)

const digits = (text: string): number => (/^\d+$/.test(text) ? Number(text) : Number.NaN)

const parseLine = (text: string): Result<string, OrderLine> => {
  const parts = text.split(":")
  if (parts.length !== 3) return err(`--line expects sku:quantity:unitPriceCents, got "${text}"`)
  const [sku = "", quantity = "", price = ""] = parts
  return flatMap(unwrap("sku", sku, Sku(sku)), (parsedSku) =>
    flatMap(unwrap("quantity", quantity, Quantity(digits(quantity))), (parsedQuantity) =>
      map(unwrap("unit price", price, Cents(digits(price))), (unitPriceCents) => ({
        sku: parsedSku,
        quantity: parsedQuantity,
        unitPriceCents,
      })),
    ),
  )
}

const parseLines = (texts: readonly string[]): Result<string, readonly OrderLine[]> => {
  const parsed = texts.map(parseLine)
  const failed = parsed.find((line) => !line.ok)
  return failed !== undefined && !failed.ok ? failed : ok(parsed.flatMap((line) => (line.ok ? [line.value] : [])))
}

const withKey = (idempotencyKey: string | undefined) => (idempotencyKey === undefined ? {} : { idempotencyKey })

/** The command line after `node src/app/cli/ordersMain.ts`, as a command or the usage error to print. */
export const parseOrdersCommand = (argv: readonly string[]): Result<string, OrdersCommand> => {
  try {
    const { positionals, values } = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        reason: { type: "string" },
        line: { type: "string", multiple: true },
        "idempotency-key": { type: "string" },
      },
    })
    const [name, ...rest] = positionals
    const key = values["idempotency-key"]
    if (name === "get" || name === "cancel") {
      const [id, ...extra] = rest
      if (id === undefined || extra.length > 0) return err(`${name} expects exactly one order id`)
      const orderId = unwrap("order id", id, OrderId(id))
      if (!orderId.ok) return orderId
      if (name === "get") {
        return values.reason !== undefined || values.line !== undefined || key !== undefined
          ? err("get takes no options")
          : ok({ name, input: { orderId: orderId.value } })
      }
      const reason = values.reason
      if (reason === undefined || !isCancelReason(reason)) return err("cancel needs --reason customer|outOfStock|paymentFailed|paymentTimeout")
      return values.line === undefined ? ok({ name, input: { orderId: orderId.value, reason }, ...withKey(key) }) : err("cancel takes no --line")
    }
    if (name === "place") {
      if (rest.length > 0 || values.reason !== undefined) return err("place takes only --line and --idempotency-key")
      const lines = parseLines(values.line ?? [])
      return lines.ok ? ok({ name, input: { lines: lines.value }, ...withKey(key) }) : lines
    }
    return err(name === undefined ? "expected a command" : `unknown command "${name}"`)
  } catch (error) {
    return err(error instanceof Error ? error.message : String(error))
  }
}
