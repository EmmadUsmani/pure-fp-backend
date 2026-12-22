import type { Workflow } from "../../core/workflow/index.ts"

/** The workflows a process can run: several versions of one name may be registered side by side. */
export type WorkflowRegistry = {
  /** The exact version an in-flight instance was started with, if this process has that code. */
  find(name: string, version: number): Workflow | undefined
  /** The highest registered version of `name`: what new runs and new children start on. */
  latest(name: string): Workflow | undefined
  /** Whether any version of `name` is registered. */
  knows(name: string): boolean
}

export const workflowRegistry = (workflows: readonly Workflow[]): WorkflowRegistry => {
  const byName = workflows.reduce(
    (names, workflow) => names.set(workflow.name, new Map(names.get(workflow.name)).set(workflow.version, workflow)),
    new Map<string, ReadonlyMap<number, Workflow>>(),
  )
  return {
    find: (name, version) => byName.get(name)?.get(version),
    latest: (name) => {
      const versions = byName.get(name)
      return versions === undefined ? undefined : versions.get(Math.max(...versions.keys()))
    },
    knows: (name) => byName.has(name),
  }
}
