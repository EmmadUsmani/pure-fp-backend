# Feature modules

A module is one feature's contribution to an application: its workflows and schedules, the handlers that carry out its requests, its HTTP routes, MCP tools and message consumers. `createBackend` wires a list of modules to a driver. Both are in `@pure-fp-backend/framework/module` ([`src/module/`](../../packages/framework/src/module/index.ts)).

The example app does not use it yet (planned).

## The manifest

`defineModule` fills in whatever is left out with nothing. Only `name` is required.

| Field | What it holds |
|---|---|
| `name` | Unique among the backend's modules |
| `workflows` | Every workflow the runtime should know. Workers run the durable ones; the dashboard and the debugging CLI list all |
| `schedules` | Cron schedules, from `defineSchedule` |
| `handlers` | `{ memory?, db? }`: one factory per driver. Each gets `{ workflowStore }`; `db` also gets `database` |
| `routes`, `tools` | From `route` and `tool` |
| `consumers` | From `kafkaConsumerDefinition` or `rabbitConsumerDefinition`: what to consume and which workflow each message runs, checked from the schema through to the workflow's input. Connection settings are the consumer role's |

## Drivers

`memoryDriver()` keeps everything in the process. `dbDriver({ database, workflowDatabase? })` takes databases you opened with `createDatabase`; the workflows live in `workflowDatabase`, or in `database` without one.

## createBackend

`createBackend({ modules, driver, workflowStore? })` calls each module's factory for the driver once and returns the combined `handlers`, the `workflowStore`, and every module's `workflows`, `durableWorkflows`, `schedules`, `routes`, `tools` and `consumers`. `workflowStore` replaces the driver's own, for tests and simulation. It starts nothing and opens no connection, and closing the databases stays with whoever created them.

It adds two things of the framework's own: the `InspectWorkflow` request with its handler over the workflow store, and the `inspectWorkflow` workflow (`workflows.inspect`) that a route, a tool or the CLI can bind to show an instance's status and the types of its recorded steps.

It throws when:

- two modules have the same name;
- two modules handle the same request type, or a module handles one the framework does;
- two modules have workflows of the same name (one module may list several versions of a name, but each once);
- two routes have the same method and path, parameter names aside;
- two schedules or two tools have the same name (a schedule's name is its cursor, a tool's is what a client calls);
- a module declares handlers but none for the driver. A module with no handlers at all is fine.

## Example

```ts
// Capture and capture belong in a .pure.ts file; they are shown inline to keep the example in one piece.
import { call, defineRequest, defineWorkflow, ok } from "@pure-fp-backend/framework"
import { createBackend, dbDriver, defineModule, memoryDriver } from "@pure-fp-backend/framework/module"
import { createDatabase } from "@pure-fp-backend/framework/db"
import { handler } from "@pure-fp-backend/framework/runtime"

const Capture = defineRequest<{ readonly orderId: string }, never, void>()("payments/Capture")
const capture = defineWorkflow({ name: "payments.capture" }, (input: { readonly orderId: string }) => call(Capture.make(input)))

const payments = defineModule({
  name: "payments",
  workflows: [capture],
  handlers: {
    memory: () => handler(Capture, async () => ok(undefined)),
    db: ({ database }) => handler(Capture, async ({ orderId }) => ok(await captureCharge(database, orderId))),
  },
})

const url = process.env["DATABASE_URL"]
const driver = url === undefined ? memoryDriver() : dbDriver({ database: createDatabase({ url }) })
const backend = createBackend({ modules: [payments], driver })
```
