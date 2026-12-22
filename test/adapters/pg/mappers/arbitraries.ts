import * as fc from "fast-check"
import type { Order } from "../../../../core/orders/index.ts"
import type { StockItem } from "../../../../core/inventory/index.ts"
import { commandSequences, run as runOrders } from "../../../core/orders/arbitraries.ts"
import { commandSequence, run as runStock } from "../../../core/inventory/arbitraries.ts"

/** Every order state some random command sequence passes through (accepted commands only, so each one is valid). */
export const orderStates: fc.Arbitrary<readonly Order[]> = commandSequences.map((sequence) =>
  runOrders(sequence).flatMap(({ after }) => (after === undefined ? [] : [after])),
)

export const stockItems: fc.Arbitrary<readonly StockItem[]> = commandSequence.map((commands) =>
  runStock(commands).map(({ after }) => after),
)

export const versions = fc.integer({ min: 0, max: 1_000 })
