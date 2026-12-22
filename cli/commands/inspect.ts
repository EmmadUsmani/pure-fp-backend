import type { WorkflowInstance } from "@pure-fp-backend/framework/runtime"
import { fail, type CliContext, type ExitCode, type OutputOptions } from "../context.ts"
import {
  compact,
  formatLease,
  formatPosition,
  formatWaiting,
  renderHistory,
  viewEntries,
  type EntryView,
} from "../format.ts"
import { findWorkflow, replayAt, type Position } from "../position.ts"

export type InspectReport = {
  readonly instance: WorkflowInstance
  readonly history: readonly EntryView[]
  readonly position: Position
}

const renderSummary = ({ instance, history, position }: InspectReport): readonly string[] => [
  `workflow  ${instance.name} (${instance.id})`,
  `version   ${instance.version}`,
  `run       ${instance.runNumber}`,
  `status    ${instance.status}`,
  `waiting   ${formatWaiting(instance.waiting)}`,
  `lease     ${formatLease(instance.lease)}`,
  `parent    ${instance.parentId ?? "-"}`,
  `input     ${compact(instance.input)}`,
  ...(instance.output === undefined ? [] : [`output    ${compact(instance.output)}`]),
  ...(instance.error === undefined ? [] : [`error     ${instance.error}`]),
  "",
  `history (${history.length} ${history.length === 1 ? "entry" : "entries"})`,
  ...(history.length === 0 ? ["  (empty)"] : renderHistory(history)),
  "",
  `replay: ${formatPosition(position)}`,
]

/** `workflow:inspect <id>`: the instance, its recorded history and what replaying it says comes next. */
export const inspect = async (context: CliContext, id: string, options: OutputOptions): Promise<ExitCode> => {
  const loaded = await context.store.load(id)
  if (loaded === undefined) return fail(context, options, `no workflow instance with id "${id}"`)
  const { instance, history } = loaded
  const workflow = findWorkflow(context.workflows, instance)
  const position: Position = workflow.ok
    ? replayAt(workflow.value, instance, history)
    : { tag: "unavailable", reason: workflow.error }
  const report: InspectReport = { instance, history: viewEntries(history), position }
  context.out(options.json ? JSON.stringify(report, null, 2) : renderSummary(report).join("\n"))
  return 0
}
