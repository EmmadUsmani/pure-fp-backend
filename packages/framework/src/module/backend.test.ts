import { describe, expect, it, vi } from "vitest"
import { call, defineRequest, defineWorkflow, InspectWorkflow, inspectWorkflow, ok } from "../core/index.pure.ts"
import type { Database } from "../db/index.ts"
import { route } from "../http/index.ts"
import { jsonReply, tool } from "../mcp/index.ts"
import { kafkaConsumer } from "../consumers/kafka.ts"
import { rabbitConsumer } from "../consumers/rabbit.ts"
import { defineSchedule, handler, runEphemeral, type Handlers } from "../runtime/index.ts"
import { memoryWorkflowStore } from "../workflow-store/memory/index.ts"
import { createBackend } from "./backend.ts"
import {
  kafkaConsumerDefinition,
  rabbitConsumerDefinition,
  type KafkaConsumerDefinition,
  type RabbitConsumerDefinition,
} from "./consumers.ts"
import { dbDriver, memoryDriver } from "./driver.ts"
import { defineModule, type DbModuleContext, type ModuleContext } from "./module.ts"

const Greet = defineRequest<{ readonly name: string }, never, string>()("test/Greet")

const greet = defineWorkflow({ name: "greet" }, (input: { readonly name: string }) => call(Greet.make(input)))
const nightly = defineWorkflow({ name: "nightly", durability: "durable" }, function* (input: { readonly name: string }) {
  return yield* call(Greet.make(input))
})

const anything = <T>() => ({
  "~standard": { version: 1 as const, vendor: "test", validate: (value: unknown) => ({ value: value as T }) },
})

const greetRoute = (path: `/${string}`, method: "GET" | "POST" = "GET") =>
  route({ method, path, input: anything<{ readonly name: string }>(), workflow: greet, respond: () => ({ status: 200 }) })

const greetTool = tool({
  name: "greet",
  description: "Greets.",
  writes: false,
  input: anything<{ readonly name: string }>(),
  inputJsonSchema: { type: "object" },
  workflow: greet,
  respond: jsonReply,
})

const greeting = (greeting: string) => handler(Greet, async ({ name }) => ok(`${greeting} ${name}`))

/** A database that must not be touched: `createBackend` opens no connection. */
const untouchable = (): Database => ({
  transaction: () => Promise.reject(new Error("touched")),
  migrate: () => Promise.reject(new Error("touched")),
  close: () => Promise.reject(new Error("touched")),
})

describe("defineModule", () => {
  it("fills in every part that was left out", () => {
    expect(defineModule({ name: "empty" })).toEqual({
      name: "empty",
      workflows: [],
      schedules: [],
      handlers: {},
      routes: [],
      tools: [],
      consumers: [],
    })
  })
})

describe("createBackend", () => {
  it("collects what every module contributes", () => {
    const schedule = defineSchedule({ name: "nightly", cron: "0 3 * * *", workflow: nightly, input: () => ({ name: "night" }) })
    const consumer = kafkaConsumerDefinition({
      topic: "names",
      groupId: "greeters",
      schema: anything<{ readonly who: string }>(),
      workflow: greet,
      toInput: ({ who }) => ({ name: who }),
    })
    const first = defineModule({ name: "first", workflows: [greet], routes: [greetRoute("/a")], tools: [greetTool] })
    const second = defineModule({
      name: "second",
      workflows: [nightly],
      schedules: [schedule],
      routes: [greetRoute("/b")],
      consumers: [consumer],
    })
    const driver = memoryDriver()

    const backend = createBackend({ modules: [first, second], driver })

    expect(backend.modules).toEqual([first, second])
    expect(backend.driver).toBe(driver)
    expect(backend.workflows).toEqual([greet, nightly, inspectWorkflow])
    expect(backend.durableWorkflows).toEqual([nightly])
    expect(backend.schedules).toEqual([schedule])
    expect(backend.routes).toEqual([...first.routes, ...second.routes])
    expect(backend.tools).toEqual([greetTool])
    expect(backend.consumers).toEqual([consumer])
    expect(consumer.kind).toBe("kafka")
  })

  it("calls each module's memory factory once, with the workflow store", async () => {
    const memory = vi.fn<(context: ModuleContext) => Handlers>(() => greeting("hello"))
    const db = vi.fn<(context: DbModuleContext) => Handlers>(() => greeting("stored"))

    const backend = createBackend({ modules: [defineModule({ name: "greetings", handlers: { memory, db } })], driver: memoryDriver() })

    expect(memory.mock.calls).toEqual([[{ workflowStore: backend.workflowStore }]])
    expect(db).not.toHaveBeenCalled()
    const run = await runEphemeral(greet, { name: "you" }, { handlers: backend.handlers })
    expect(run.ok && run.output).toEqual(ok("hello you"))
  })

  it("calls each module's db factory once, with the application database and the workflow store", () => {
    const database = untouchable()
    const memory = vi.fn<(context: ModuleContext) => Handlers>(() => greeting("hello"))
    const db = vi.fn<(context: DbModuleContext) => Handlers>(() => greeting("stored"))

    const backend = createBackend({
      modules: [defineModule({ name: "greetings", handlers: { memory, db } })],
      driver: dbDriver({ database, workflowDatabase: untouchable() }),
    })

    expect(db.mock.calls).toEqual([[{ workflowStore: backend.workflowStore, database }]])
    expect(db.mock.calls[0]?.[0].database).toBe(database)
    expect(memory).not.toHaveBeenCalled()
  })

  it("handles the framework's workflow inspection against its own store", async () => {
    const backend = createBackend({ modules: [], driver: memoryDriver() })
    await backend.workflowStore.create({ id: "w1", name: "nightly", version: 1, input: {} })

    const run = await runEphemeral(inspectWorkflow, { workflowId: "w1" }, { handlers: backend.handlers })

    expect(run.ok && run.output).toMatchObject(ok({ workflowId: "w1", name: "nightly", status: "running" }))
    expect(backend.workflows).toEqual([inspectWorkflow])
  })

  describe("the workflow store", () => {
    it("is the one it is given", () => {
      const workflowStore = memoryWorkflowStore()
      expect(createBackend({ modules: [], driver: memoryDriver(), workflowStore }).workflowStore).toBe(workflowStore)
      expect(createBackend({ modules: [], driver: dbDriver({ database: untouchable() }), workflowStore }).workflowStore).toBe(workflowStore)
    })

    it("is a new memory store for the memory driver", async () => {
      const driver = memoryDriver()
      const first = createBackend({ modules: [], driver }).workflowStore
      await first.create({ id: "w1", name: "nightly", version: 1, input: {} })
      expect(await first.load("w1")).toBeDefined()
      expect(await createBackend({ modules: [], driver }).workflowStore.load("w1")).toBeUndefined()
    })

    it("is in the workflow database for the db driver, or else in the application database", async () => {
      const failing = (message: string): Database => ({ ...untouchable(), transaction: () => Promise.reject(new Error(message)) })
      const application = failing("application")

      const separate = createBackend({ modules: [], driver: dbDriver({ database: application, workflowDatabase: failing("workflow") }) })
      const shared = createBackend({ modules: [], driver: dbDriver({ database: application }) })

      await expect(separate.workflowStore.load("w1")).rejects.toThrow("workflow")
      await expect(shared.workflowStore.load("w1")).rejects.toThrow("application")
    })
  })

  describe("refuses", () => {
    const build = (...modules: Parameters<typeof createBackend>[0]["modules"]) => () => createBackend({ modules, driver: memoryDriver() })

    it("a module without handlers for the driver", () => {
      const payments = defineModule({ name: "payments", handlers: { memory: () => greeting("hello") } })
      expect(() => createBackend({ modules: [payments], driver: dbDriver({ database: untouchable() }) })).toThrow(
        'Module "payments" has no handlers for the "db" driver.',
      )
      const stored = defineModule({ name: "payments", handlers: { db: () => greeting("stored") } })
      expect(build(stored)).toThrow('Module "payments" has no handlers for the "memory" driver.')
    })

    it("but not a module with no handlers at all", () => {
      const routesOnly = defineModule({ name: "checkout", routes: [greetRoute("/checkout")], handlers: {} })
      expect(() => createBackend({ modules: [routesOnly], driver: dbDriver({ database: untouchable() }) })).not.toThrow()
      expect(build(routesOnly)).not.toThrow()
    })

    it("two modules with the same name", () => {
      expect(build(defineModule({ name: "orders" }), defineModule({ name: "orders" }))).toThrow('Two modules are named "orders".')
    })

    it("two modules handling the same request type", () => {
      const handlers = { memory: () => greeting("hello") }
      expect(build(defineModule({ name: "a", handlers }), defineModule({ name: "b", handlers }))).toThrow(
        'Request "test/Greet" is handled by both module "a" and module "b".',
      )
    })

    it("a module handling a request the framework handles", () => {
      const nosy = defineModule({
        name: "nosy",
        handlers: { memory: () => handler(InspectWorkflow, async () => ({ ok: false, error: { tag: "WorkflowNotFound" } })) },
      })
      expect(build(nosy)).toThrow('Request "workflows/Inspect" is handled by both the framework and module "nosy"')
    })

    it("two modules with workflows of the same name, whatever their versions", () => {
      const next = defineWorkflow({ name: "greet", version: 2 }, greet.body)
      expect(build(defineModule({ name: "a", workflows: [greet] }), defineModule({ name: "b", workflows: [next] }))).toThrow(
        'Workflow "greet" is defined by both module "a" and module "b".',
      )
      expect(build(defineModule({ name: "a", workflows: [defineWorkflow({ name: inspectWorkflow.name }, greet.body)] }))).toThrow(
        'Workflow "workflows.inspect" is defined by both the framework and module "a".',
      )
    })

    it("one version of a workflow listed twice, but not two versions side by side", () => {
      const next = defineWorkflow({ name: "greet", version: 2 }, greet.body)
      expect(build(defineModule({ name: "a", workflows: [greet, next] }))).not.toThrow()
      expect(build(defineModule({ name: "a", workflows: [greet, greet] }))).toThrow(
        'Module "a" lists workflow "greet" version 1 twice.',
      )
    })

    it("two routes with the same method and path", () => {
      const module = (name: string, path: `/${string}`) => defineModule({ name, routes: [greetRoute(path)] })
      expect(build(module("a", "/orders/:id"), module("b", "/orders/:orderId"))).toThrow(
        'Route GET /orders/:orderId is declared by both module "a" and module "b".',
      )
      expect(build(module("a", "/orders/:id"), defineModule({ name: "b", routes: [greetRoute("/orders/:id", "POST")] }))).not.toThrow()
    })

    it("two schedules or two tools with the same name", () => {
      const schedule = defineSchedule({ name: "nightly", cron: "0 3 * * *", workflow: nightly, input: () => ({ name: "night" }) })
      expect(build(defineModule({ name: "a", schedules: [schedule] }), defineModule({ name: "b", schedules: [schedule] }))).toThrow(
        'The schedule "nightly" is declared by both module "a" and module "b".',
      )
      expect(build(defineModule({ name: "a", tools: [greetTool] }), defineModule({ name: "b", tools: [greetTool] }))).toThrow(
        'The tool "greet" is declared by both module "a" and module "b".',
      )
    })
  })
})

describe("consumer definitions", () => {
  const schema = anything<{ readonly who: string }>()

  it("carry their kind and settings", () => {
    const definition = rabbitConsumerDefinition({
      exchange: "warehouse",
      queue: "shipments",
      routingKey: "shipped",
      deadLetterExchange: "dead",
      schema,
      workflow: greet,
      toInput: ({ who }) => ({ name: who }),
    })
    expect(definition).toMatchObject({ kind: "rabbit", exchange: "warehouse", queue: "shipments", deadLetterExchange: "dead" })
  })

  it("have the fields the brokers' consumers take, without a cast", () => {
    // Type-checked only: calling either would open a broker client.
    const kafka = (definition: KafkaConsumerDefinition) =>
      kafkaConsumer({ ...definition, brokers: [], runtime: { handlers: {} } })
    const rabbit = (definition: RabbitConsumerDefinition) =>
      rabbitConsumer({ ...definition, url: "amqp://localhost", runtime: { handlers: {} } })
    expect([kafka, rabbit]).toHaveLength(2)
  })

  it("are type-checked from the schema through to the workflow's input", () => {
    const wrongInput = () =>
      kafkaConsumerDefinition({
        topic: "names",
        groupId: "greeters",
        schema,
        workflow: greet,
        // @ts-expect-error the workflow takes `{ name }`
        toInput: ({ who }) => ({ who }),
      })
    const wrongMessage = () =>
      kafkaConsumerDefinition({
        topic: "names",
        groupId: "greeters",
        schema,
        workflow: greet,
        // @ts-expect-error the schema yields no `missing`
        toInput: ({ missing }) => ({ name: String(missing) }),
      })
    expect([wrongInput, wrongMessage]).toHaveLength(2)
  })
})
