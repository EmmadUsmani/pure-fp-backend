import { readFileSync } from "node:fs"
import { stepKey, type History, type HistoryEntry } from "@pure-fp-backend/framework"
import type { HandlerContext } from "@pure-fp-backend/framework/runtime"
import { CapturePayment } from "../../core/payments/index.ts"

/** The workflow instance the model checks; the model derives every step key from it. */
export const FIXTURE_WORKFLOW_ID = "checkout-o1"

/** A history `scripts/trace-to-fixture.mjs` wrote from a model counterexample. */
export const loadHistoryFixture = (name: string): History =>
  JSON.parse(readFileSync(new URL(`./${name}.history.json`, import.meta.url), "utf8")) as History

export const captureSteps = (history: History): History => history.filter((entry) => entry.request.type === CapturePayment.type)

/** What the runtime tells an adapter when it carries out `entry`, on the first run of the step and on every re-run. */
export const contextOf = (entry: HistoryEntry): HandlerContext => ({
  workflowId: FIXTURE_WORKFLOW_ID,
  path: entry.path,
  idempotencyKey: stepKey(FIXTURE_WORKFLOW_ID, entry.path),
  signal: new AbortController().signal,
})
