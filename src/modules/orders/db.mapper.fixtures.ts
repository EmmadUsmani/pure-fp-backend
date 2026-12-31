import * as fc from "fast-check"
import type { Order } from "./types.pure.ts"
import type { StockItem } from "../inventory/index.pure.ts"
import { commandSequences, run as runOrders } from "./arbitraries.fixtures.ts"
import { commandSequence, run as runStock } from "../inventory/arbitraries.fixtures.ts"

/** Every order state some random command sequence passes through (accepted commands only, so each one is valid). */
export const orderStates: fc.Arbitrary<readonly Order[]> = commandSequences.map((sequence) =>
  runOrders(sequence).flatMap(({ after }) => (after === undefined ? [] : [after])),
)

export const stockItems: fc.Arbitrary<readonly StockItem[]> = commandSequence.map((commands) =>
  runStock(commands).map(({ after }) => after),
)

export const versions = fc.integer({ min: 0, max: 1_000 })
