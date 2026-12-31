import { describe, expect, it } from "vitest"
import { replay, type History, type Workflow } from "../core/index.pure.ts"
import { workflowRegistry } from "../runtime/index.ts"

/** A history recorded by an earlier deploy, with the workflow and input it was recorded from. */
export type CorpusEntry = {
  /** Names the entry in the test report. */
  readonly name: string
  readonly workflow: string
  /** The code version the instance was started with. Defaults to 1, the default version of `defineWorkflow`. */
  readonly version?: number
  readonly input: unknown
  readonly history: History
}

export type CorpusVerdict = { readonly ok: true } | { readonly ok: false; readonly reason: string }

/** Replays one recorded history against the current code: it passes unless the code no longer yields what was recorded. */
export const replayEntry = (workflows: readonly Workflow<never, unknown>[], entry: CorpusEntry): CorpusVerdict => {
  const registry = workflowRegistry(workflows)
  const version = entry.version ?? 1
  const workflow = registry.find(entry.workflow, version)
  if (workflow === undefined) {
    return {
      ok: false,
      reason: registry.knows(entry.workflow)
        ? `workflow "${entry.workflow}" is registered, but not at version ${version}`
        : `workflow "${entry.workflow}" is not registered`,
    }
  }
  try {
    const replayed = replay(workflow, entry.input as never, entry.history)
    switch (replayed.tag) {
      case "next":
      case "done":
        return { ok: true }
      case "nonDeterminism":
        return {
          ok: false,
          reason: `nonDeterminism at step ${replayed.path}: recorded ${replayed.recorded.type}, the code now yields ${replayed.yielded.type}`,
        }
      case "historyTooLong":
        return { ok: false, reason: `the history has an entry at step ${replayed.path}, but the workflow finished before it` }
    }
  } catch (error) {
    return { ok: false, reason: `the workflow body threw: ${error instanceof Error ? error.message : String(error)}` }
  }
}

/**
 * Registers one test per recorded history that replays it against `workflows`, the code about to be deployed.
 * A change to a workflow that in-flight instances cannot replay fails here, before it ships: version it instead.
 */
export const replayCorpus = (workflows: readonly Workflow<never, unknown>[], entries: readonly CorpusEntry[]): void => {
  describe("replay corpus", () => {
    it("is not empty", () => {
      expect(entries.length).toBeGreaterThan(0)
    })

    it.each(entries.map((entry) => [entry.name, entry] as const))("%s replays without nonDeterminism", (_name, entry) => {
      expect(replayEntry(workflows, entry)).toEqual({ ok: true })
    })
  })
}
