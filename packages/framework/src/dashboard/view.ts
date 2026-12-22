import { assertNever, type History, type Workflow } from "../core/index.ts"
import type { InstanceStatus, InstanceSummary, Waiting, WorkflowInstance } from "../runtime/index.ts"
import { compact, outcomeOf, type Verdict } from "../cli/format.ts"
import { findWorkflow, replayAt, type Position } from "../cli/position.ts"
import { failureKindOf, failureMeaning, type FailureKind } from "./failures.ts"

/** A payload as the page and the JSON show it: a one-line preview, and the whole value pretty-printed (cut at `maxFullLength`). */
export type ValueView = { readonly preview: string; readonly full: string }

export const previewLength = 100
export const maxFullLength = 10_000

export const valueView = (value: unknown): ValueView => {
  const full = JSON.stringify(value, null, 2) ?? "undefined"
  return {
    preview: compact(value, previewLength),
    full: full.length <= maxFullLength ? full : `${full.slice(0, maxFullLength)}\n… ${full.length - maxFullLength} more characters`,
  }
}

/** An instance in a listing. `error` is the recorded failure text, so it is there only when payloads are revealed; `failure` says what kind it was. */
export type SummaryView = Omit<InstanceSummary, "error"> & {
  readonly error?: string
  readonly failure?: { readonly kind: FailureKind; readonly meaning: string }
}

export const summaryView = (summary: InstanceSummary, revealPayloads: boolean): SummaryView => {
  const { error, ...rest } = summary
  const kind = summary.status === "failed" ? failureKindOf(error) : undefined
  return {
    ...rest,
    ...(revealPayloads && error !== undefined ? { error } : {}),
    ...(kind === undefined ? {} : { failure: { kind, meaning: failureMeaning[kind] } }),
  }
}

export type HistoryEntryView = {
  readonly index: number
  readonly path: string
  readonly requestType: string
  readonly outcome: Verdict
  /** The request's payload and the result's value or error; only when payloads are revealed. */
  readonly payload?: ValueView
  readonly result?: ValueView
}

/** The value of a success, the error of a failure, otherwise the raw answer (a few framework answers are neither). */
const resultValue = (result: unknown): unknown => {
  if (outcomeOf(result) === "-") return result
  const { ok, value, error } = result as { readonly ok: boolean; readonly value?: unknown; readonly error?: unknown }
  return ok ? value : error
}

export const historyView = (history: History, revealPayloads: boolean): readonly HistoryEntryView[] =>
  history.map(({ path, request, result }, index) => ({
    index,
    path,
    requestType: request.type,
    outcome: outcomeOf(result),
    ...(revealPayloads ? { payload: valueView(request.payload), result: valueView(resultValue(result)) } : {}),
  }))

/** What replaying the recorded history says: where the workflow would go next, or why it cannot. */
export type PositionView = {
  readonly tag: Position["tag"]
  readonly summary: string
  readonly path?: string
  readonly requestType?: string
  readonly recordedType?: string
  readonly yieldedType?: string
  /** The request's payload, the output, or the error message; only when payloads are revealed. */
  readonly detail?: ValueView
}

export const positionView = (position: Position, revealPayloads: boolean): PositionView => {
  const detail = (value: unknown): { readonly detail?: ValueView } => (revealPayloads ? { detail: valueView(value) } : {})
  switch (position.tag) {
    case "next":
      return {
        tag: "next",
        summary: `Next, the workflow asks for ${position.request.type} (step ${position.path}).`,
        path: position.path,
        requestType: position.request.type,
        ...detail(position.request.payload),
      }
    case "done":
      return { tag: "done", summary: "Replay runs to the end: the recorded history completes the workflow.", ...detail(position.output) }
    case "nonDeterminism":
      return {
        tag: "nonDeterminism",
        summary: `Non-determinism at step ${position.path}: the history recorded ${position.recorded.type}, the code now yields ${position.yielded.type}.`,
        path: position.path,
        recordedType: position.recorded.type,
        yieldedType: position.yielded.type,
        ...detail({ recorded: position.recorded.payload, yielded: position.yielded.payload }),
      }
    case "historyTooLong":
      return {
        tag: "historyTooLong",
        summary: `The workflow finishes before the recorded entries from step ${position.path} on.`,
        path: position.path,
      }
    case "replayFailed":
      return { tag: "replayFailed", summary: "The workflow body threw while replaying.", ...detail(position.message) }
    case "unavailable":
      return { tag: "unavailable", summary: `Cannot replay: ${position.reason}.` }
    default:
      return assertNever(position)
  }
}

export type LeaseView = { readonly owner: string; readonly untilEpochMillis: number; readonly live: boolean }

export type InstanceView = {
  readonly id: string
  readonly name: string
  readonly version: number
  readonly status: InstanceStatus
  readonly runNumber: number
  readonly waiting?: Waiting
  readonly lease?: LeaseView
  readonly parentId?: string
  readonly failure?: { readonly kind: FailureKind; readonly meaning: string }
  /** The recorded failure text, the input and the output; only when payloads are revealed. */
  readonly error?: string
  readonly input?: ValueView
  readonly output?: ValueView
}

export const instanceView = (instance: WorkflowInstance, revealPayloads: boolean, nowEpochMillis: number): InstanceView => {
  const kind = instance.status === "failed" ? failureKindOf(instance.error) : undefined
  return {
    id: instance.id,
    name: instance.name,
    version: instance.version,
    status: instance.status,
    runNumber: instance.runNumber,
    ...(instance.waiting === undefined ? {} : { waiting: instance.waiting }),
    ...(instance.lease === undefined ? {} : { lease: { ...instance.lease, live: instance.lease.untilEpochMillis > nowEpochMillis } }),
    ...(instance.parentId === undefined ? {} : { parentId: instance.parentId }),
    ...(kind === undefined ? {} : { failure: { kind, meaning: failureMeaning[kind] } }),
    ...(revealPayloads
      ? {
          ...(instance.error === undefined ? {} : { error: instance.error }),
          input: valueView(instance.input),
          ...(instance.output === undefined ? {} : { output: valueView(instance.output) }),
        }
      : {}),
  }
}

export type InstanceReport = {
  readonly instance: InstanceView
  /** Instances this one started, newest first; `moreChildren` when there are more than listed. */
  readonly children: readonly SummaryView[]
  readonly moreChildren: boolean
  readonly history: readonly HistoryEntryView[]
  readonly position: PositionView
  readonly payloadsRevealed: boolean
}

/** Where replaying `history` against the registered code leaves the instance; the same answer `workflow:inspect` gives. */
export const positionOf = (
  workflows: readonly Workflow<never, unknown>[],
  instance: WorkflowInstance,
  history: History,
): Position => {
  const workflow = findWorkflow(workflows, instance)
  return workflow.ok ? replayAt(workflow.value, instance, history) : { tag: "unavailable", reason: workflow.error }
}
