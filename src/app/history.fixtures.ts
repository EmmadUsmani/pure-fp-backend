import { readFileSync } from "node:fs"
import { stepKey, type History, type HistoryEntry } from "@pure-fp-backend/framework"
import type { HandlerContext } from "@pure-fp-backend/framework/runtime"
import { CapturePayment } from "../modules/payments/index.pure.ts"

/** The workflow instance the model checks; the model derives every step key from it. */
export const FIXTURE_WORKFLOW_ID = "checkout-o1"

/** Where the recorded histories are kept: next to the checkout they were recorded from. */
export const historiesDirectory = new URL("../modules/checkout/", import.meta.url)

/** A history `scripts/trace-to-fixture.mjs` wrote from a model counterexample. */
export const loadHistoryFixture = (name: string): History =>
  JSON.parse(readFileSync(new URL(`${name}.history.json`, historiesDirectory), "utf8")) as History

export const captureSteps = (history: History): History => history.filter((entry) => entry.request.type === CapturePayment.type)

/** What the runtime tells an adapter when it carries out `entry`, on the first run of the step and on every re-run. */
export const contextOf = (entry: HistoryEntry): HandlerContext => ({
  workflowId: FIXTURE_WORKFLOW_ID,
  path: entry.path,
  idempotencyKey: stepKey(FIXTURE_WORKFLOW_ID, entry.path),
  signal: new AbortController().signal,
})
