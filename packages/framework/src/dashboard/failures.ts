export type FailureKind = "nonDeterminism" | "historyTooLong" | "unregisteredWorkflow" | "workflowThrew" | "other"

type KnownFailure = { readonly kind: Exclude<FailureKind, "other">; readonly recordedAs: string }

/** How the worker words the failures it records when an instance cannot be replayed (see `advance.ts`). */
const knownFailures: readonly KnownFailure[] = [
  { kind: "nonDeterminism", recordedAs: "non-determinism at step" },
  { kind: "historyTooLong", recordedAs: "history is longer than the workflow" },
  { kind: "unregisteredWorkflow", recordedAs: "unknown workflow" },
  { kind: "workflowThrew", recordedAs: "workflow threw:" },
]

export const failureKindOf = (error: string | undefined): FailureKind =>
  knownFailures.find(({ recordedAs }) => error?.startsWith(recordedAs) === true)?.kind ?? "other"

/** What each kind of failure means and what to do about it, for the page; no instance data. */
export const failureMeaning: Readonly<Record<FailureKind, string>> = {
  nonDeterminism:
    "The workflow code no longer yields the requests this instance recorded, usually because it was changed without a new version. Restore the old code or register the old version beside the new one.",
  historyTooLong: "The recorded history is longer than the workflow now runs. The code lost steps it used to take.",
  unregisteredWorkflow: "No workflow of this name and version is registered in the process that ran it.",
  workflowThrew: "The workflow body threw while it was being replayed or resumed.",
  other: "The instance ended with an error.",
}
