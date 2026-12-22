import { deepEqual, type History, type Request } from "@pure-fp-backend/framework"
import type { WorkflowInstance } from "@pure-fp-backend/framework/runtime"
import { differences } from "../diff.ts"
import { fail, type CliContext, type ExitCode, type OutputOptions } from "../context.ts"
import {
  formatPosition,
  formatRequest,
  formatResult,
  renderHistory,
  viewEntries,
  type EntryView,
} from "../format.ts"
import { findWorkflow, replayAt, type Position } from "../position.ts"

/** What to replay: the first `step` entries (time travel), or the whole run with entry `step`'s result swapped for `result`. */
export type ReplayMode =
  | { readonly kind: "until"; readonly step: number }
  | { readonly kind: "whatIf"; readonly step: number; readonly result: unknown }

export type UntilReport = {
  readonly instanceId: string
  readonly workflow: string
  readonly historyLength: number
  readonly used: readonly EntryView[]
  readonly position: Position
}

export type WhatIfReport = {
  readonly instanceId: string
  readonly workflow: string
  readonly step: number
  readonly request: Request
  readonly recordedResult: unknown
  readonly whatIfResult: unknown
  /** Replaying the entries up to and including `step`: what the workflow asks for right after the answer. */
  readonly next: Position
  readonly recordedNext: Position
  readonly sameNext: boolean
  /** Replaying the whole recorded run with the swapped answer, so every later recorded answer is assumed to still hold. */
  readonly laterAnswersHold: Position
  /** When the later answers do not hold up, where the request the workflow would now yield differs from the recorded one (`payload.order.status: "paid" -> "cancelled"`). */
  readonly requestDifferences: readonly string[]
}

const label = (instance: WorkflowInstance): string => `${instance.name} (${instance.id}) run ${instance.runNumber}`

const renderUntil = (instance: WorkflowInstance, { used, historyLength, position }: UntilReport): readonly string[] => [
  `${label(instance)}: replayed the first ${used.length} of ${historyLength} history entries`,
  ...(used.length === 0 ? [] : ["", ...renderHistory(used)]),
  "",
  `position: ${formatPosition(position)}`,
]

const divergence = (position: Position, requestDifferences: readonly string[]): readonly string[] => {
  if (position.tag === "nonDeterminism") {
    return position.recorded.type === position.yielded.type
      ? [`diverges at step ${position.path}: would yield ${position.yielded.type} with a different payload`, ...requestDifferences.map((line) => `    ${line}`)]
      : [`diverges at step ${position.path}: would yield ${formatRequest(position.yielded)}`, `    where the run recorded ${formatRequest(position.recorded)}`]
  }
  if (position.tag === "done") return [`runs to the end and finishes with ${formatPosition(position)}`]
  if (position.tag === "next") return [`uses every recorded entry, then ${formatPosition(position)}`]
  return [formatPosition(position)]
}

const renderWhatIf = (instance: WorkflowInstance, report: WhatIfReport): readonly string[] => [
  `${label(instance)}: what if step ${report.step} (${report.request.type}) had been answered ${formatResult(report.whatIfResult)}`,
  `  (recorded: ${formatResult(report.recordedResult)})`,
  "",
  `after that answer: ${formatPosition(report.next)}`,
  report.sameNext
    ? "  (the same request the recorded run made at this point)"
    : `  (the recorded run ${formatPosition(report.recordedNext)})`,
  "",
  "if every later recorded answer still held, the run",
  ...divergence(report.laterAnswersHold, report.requestDifferences).map((line) => `  ${line}`),
]

const untilReport = (instance: WorkflowInstance, history: History, step: number, position: Position): UntilReport => ({
  instanceId: instance.id,
  workflow: instance.name,
  historyLength: history.length,
  used: viewEntries(history.slice(0, step)),
  position,
})

const withResultAt = (history: History, step: number, result: unknown): History =>
  history.map((entry, index) => (index === step ? { ...entry, result } : entry))

/**
 * `workflow:replay <id> --until <k>` and `--what-if <k>=<json>`: rebuilds the workflow's position from part of its
 * history (`k` indexes the `#` column of `workflow:inspect`), without running anything.
 */
export const replayCommand = async (
  context: CliContext,
  id: string,
  mode: ReplayMode,
  options: OutputOptions,
): Promise<ExitCode> => {
  const loaded = await context.store.load(id)
  if (loaded === undefined) return fail(context, options, `no workflow instance with id "${id}"`)
  const { instance, history } = loaded
  const workflow = findWorkflow(context.workflows, instance)
  if (!workflow.ok) return fail(context, options, `cannot replay "${id}": ${workflow.error}`)
  const replayPrefix = (entries: History): Position => replayAt(workflow.value, instance, entries)

  if (mode.kind === "until") {
    if (mode.step > history.length) {
      return fail(context, options, `"${id}" has ${history.length} history entries, so --until ${mode.step} is out of range (0 to ${history.length})`)
    }
    const report = untilReport(instance, history, mode.step, replayPrefix(history.slice(0, mode.step)))
    context.out(options.json ? JSON.stringify(report, null, 2) : renderUntil(instance, report).join("\n"))
    return 0
  }

  const recorded = history[mode.step]
  if (recorded === undefined) {
    return fail(context, options, `"${id}" has ${history.length} history entries, so there is no step ${mode.step} to change`)
  }
  const changed = withResultAt(history, mode.step, mode.result)
  const next = replayPrefix(changed.slice(0, mode.step + 1))
  const recordedNext = replayPrefix(history.slice(0, mode.step + 1))
  const laterAnswersHold = replayPrefix(changed)
  const report: WhatIfReport = {
    instanceId: instance.id,
    workflow: instance.name,
    step: mode.step,
    request: recorded.request,
    recordedResult: recorded.result,
    whatIfResult: mode.result,
    next,
    recordedNext,
    sameNext: deepEqual(next, recordedNext),
    laterAnswersHold,
    requestDifferences:
      laterAnswersHold.tag === "nonDeterminism"
        ? differences(laterAnswersHold.recorded.payload, laterAnswersHold.yielded.payload, "payload")
        : [],
  }
  context.out(options.json ? JSON.stringify(report, null, 2) : renderWhatIf(instance, report).join("\n"))
  return 0
}
