import { describe, expect, it } from "vitest"
import { All, defineRequest, err, InspectWorkflow, inspectWorkflow, ok } from "../core/index.pure.ts"
import { memoryWorkflowStore } from "../workflow-store/memory/index.ts"
import { inspectHandlers } from "./inspect.ts"
import { runEphemeral } from "./runEphemeral.ts"

const Ping = defineRequest<{ readonly secret: string }, never, string>()("test/Ping")

const inspect = async (store = memoryWorkflowStore(), workflowId = "w1") => {
  const run = await runEphemeral(inspectWorkflow, { workflowId }, { handlers: inspectHandlers(store) })
  if (!run.ok) throw new Error(run.error.message)
  return run.output
}

describe("inspecting a workflow", () => {
  it("keeps the request type and workflow name that stored histories and the CLI depend on", () => {
    expect(InspectWorkflow.type).toBe("workflows/Inspect")
    expect(inspectWorkflow.name).toBe("workflows.inspect")
  })

  it("answers WorkflowNotFound for an unknown instance", async () => {
    expect(await inspect()).toEqual(err({ tag: "WorkflowNotFound" }))
  })

  it("reports the status and the types of the recorded steps, never their payloads", async () => {
    const store = memoryWorkflowStore()
    await store.create({ id: "w1", name: "demo", version: 1, input: {} })
    const handlers = inspectHandlers(store)
    await store.append("w1", { path: "0", request: Ping.make({ secret: "hidden" }), result: ok("pong") }, 0)
    await store.append("w1", { path: "1", request: All.make({ requests: [Ping.make({ secret: "hidden" })] }), result: ok([]) }, 1)
    await store.setStatus("w1", { status: "waiting", waiting: { kind: "signal", signals: ["go"] } })

    const run = await runEphemeral(inspectWorkflow, { workflowId: "w1" }, { handlers })

    expect(run.ok && run.output).toEqual(
      ok({
        workflowId: "w1",
        name: "demo",
        status: "waiting",
        waitingForSignals: ["go"],
        historyLength: 2,
        steps: [
          { path: "0", type: "test/Ping" },
          { path: "1", type: All.type, items: ["test/Ping"] },
        ],
      }),
    )
    expect(JSON.stringify(run)).not.toContain("hidden")
  })
})
