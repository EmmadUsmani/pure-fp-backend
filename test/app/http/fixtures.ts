import { createApp, route, type RouteInput, type StandardSchemaV1 } from "../../../app/http/index.ts"
import { handler } from "../../../app/runtime/index.ts"
import { ok } from "../../../core/result.ts"
import { call, defineRequest, defineWorkflow } from "../../../core/workflow/index.ts"

/** A hand-written Standard Schema: the framework accepts any validator that implements the interface. */
const schema = <I>(parse: (input: Partial<RouteInput>) => I | string): StandardSchemaV1<Partial<RouteInput>, I> => ({
  "~standard": {
    version: 1,
    vendor: "test",
    validate: (value) => {
      const parsed = parse(value as Partial<RouteInput>)
      return typeof parsed === "string" ? { issues: [{ message: parsed }] } : { value: parsed }
    },
  },
})

const Double = defineRequest<{ readonly n: number }, never, number>()("test/Double")

/** The workflow ids the `Double` handler was invoked under, in order. */
export const handledWorkflowIds: string[] = []

const double = defineWorkflow({ name: "double" }, function* (input: { readonly id: string; readonly n: number }) {
  const doubled = yield* call(Double.make({ n: input.n }))
  return { id: input.id, doubled: doubled.ok ? doubled.value : -1 }
})

const crash = defineWorkflow({ name: "crash" }, function* () {
  yield* call(Double.make({ n: 1 }))
  throw new Error("boom")
})

const doubleInput = schema(({ params, query, body }) => {
  const id = params?.["id"]
  const n = Number(query?.["n"] ?? (body as { readonly n?: unknown } | undefined)?.n)
  if (id === undefined) return "id is required"
  return Number.isFinite(n) ? { id, n } : "n must be a number"
})

export const testApp = () =>
  createApp(
    [
      route({
        method: "GET",
        path: "/items/:id",
        input: doubleInput,
        workflow: double,
        respond: (output) => ({ status: 200, body: output }),
      }),
      route({
        method: "POST",
        path: "/items/:id",
        input: doubleInput,
        workflow: double,
        respond: (output) => ({ status: 201, body: output }),
      }),
      route({
        method: "DELETE",
        path: "/items/:id",
        input: doubleInput,
        workflow: double,
        respond: () => ({ status: 204 }),
      }),
      route({
        method: "GET",
        path: "/crash",
        input: schema(() => undefined),
        workflow: crash,
        respond: () => ({ status: 200 }),
      }),
    ],
    {
      handlers: handler(Double, async ({ n }, { workflowId }) => {
        handledWorkflowIds.push(workflowId)
        return ok(n * 2)
      }),
    },
  )
