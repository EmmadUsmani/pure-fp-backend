import { assertNever } from "../core/assertNever.ts"
import type { HistoryEntry, Request } from "../core/workflow/index.ts"
import type { Lease, Waiting } from "../app/runtime/index.ts"
import type { Position } from "./position.ts"

export const truncate = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`)

/** One-line JSON, cut to `max` characters. */
export const compact = (value: unknown, max = 80): string => truncate(JSON.stringify(value) ?? "undefined", max)

export const renderTable = (header: readonly string[], rows: readonly (readonly string[])[]): readonly string[] => {
  const widths = header.map((title, column) => Math.max(title.length, ...rows.map((row) => (row[column] ?? "").length)))
  const line = (cells: readonly string[]) => cells.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join("  ").trimEnd()
  return [line(header), ...rows.map(line)]
}

export const formatRequest = (request: Request, max = 100): string => `${request.type} ${compact(request.payload, max)}`

export type Verdict = "ok" | "err" | "-"

export type EntryView = {
  readonly index: number
  readonly path: string
  readonly request: Request
  readonly result: unknown
  /** Whether the recorded result was a success or a failure `Result`; `-` for the few framework answers that are not one. */
  readonly outcome: Verdict
}

const isResult = (value: unknown): value is { readonly ok: boolean; readonly value?: unknown; readonly error?: unknown } =>
  typeof value === "object" && value !== null && "ok" in value && typeof value.ok === "boolean"

export const outcomeOf = (result: unknown): Verdict => (!isResult(result) ? "-" : result.ok ? "ok" : "err")

/** The result without its `ok` wrapper: the value of a success, the error of a failure, otherwise the raw answer. */
const payloadOf = (result: unknown): unknown => (!isResult(result) ? result : result.ok ? result.value : result.error)

export const formatResult = (result: unknown, max = 100): string => {
  const outcome = outcomeOf(result)
  return `${outcome === "-" ? "" : `${outcome} `}${compact(payloadOf(result), max)}`
}

export const viewEntries = (history: readonly HistoryEntry[]): readonly EntryView[] =>
  history.map((entry, index) => ({ index, path: entry.path, request: entry.request, result: entry.result, outcome: outcomeOf(entry.result) }))

export const renderHistory = (views: readonly EntryView[]): readonly string[] =>
  renderTable(
    ["#", "path", "request", "payload", "ok", "result"],
    views.map(({ index, path, request, result, outcome }) => [
      String(index),
      path,
      request.type,
      compact(request.payload, 48),
      outcome,
      compact(payloadOf(result), 48),
    ]),
  )

const isoTime = (epochMillis: number): string => new Date(epochMillis).toISOString()

export const formatWaiting = (waiting: Waiting | undefined): string => {
  if (waiting === undefined) return "-"
  if (waiting.kind === "timer") return `timer until ${isoTime(waiting.wakeAtEpochMillis)}`
  const deadline = waiting.deadlineEpochMillis === undefined ? "" : `, deadline ${isoTime(waiting.deadlineEpochMillis)}`
  return `signal ${waiting.signals.join(" | ")}${deadline}`
}

export const formatLease = (lease: Lease | undefined): string =>
  lease === undefined ? "-" : `${lease.owner} until ${isoTime(lease.untilEpochMillis)}`

export const formatPosition = (position: Position): string => {
  switch (position.tag) {
    case "next":
      return `next ${formatRequest(position.request)} (step ${position.path})`
    case "done":
      return `done ${compact(position.output)}`
    case "nonDeterminism":
      return `nonDeterminism at step ${position.path}: recorded ${formatRequest(position.recorded)}, the code now yields ${formatRequest(position.yielded)}`
    case "historyTooLong":
      return `historyTooLong at step ${position.path}: the workflow finished before reaching the recorded entries from there`
    case "replayFailed":
      return `replayFailed: ${position.message}`
    case "unavailable":
      return `unavailable (${position.reason})`
    default:
      return assertNever(position)
  }
}
