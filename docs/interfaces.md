# Same workflow, five interfaces

An operation does not care which interface called it. `placeOrder` is one workflow: it loads, decides, saves and starts the checkout. An HTTP route, a WebSocket message, an MCP tool, a command line and a broker consumer each run that workflow unchanged. Each interface is a thin adapter around it that does three things:

1. **Decode** the trigger (a request, a message, a tool call, an argument list) into the workflow's input, rejecting what is not valid.
2. **Run** the workflow with `runEphemeral`, under a workflow id the interface chooses.
3. **Encode** the output as the interface's reply (a status and body, a tool result, JSON on stdout, an ack).

Nothing else belongs in an interface. Business rules stay in the workflow, so a rule changed once changes everywhere, and a test of the workflow covers every way in.

| Interface | Trigger | Binding | Read more |
|---|---|---|---|
| HTTP | a request | `route({ method, path, input, workflow, respond })` from [`@pure-fp-backend/framework/http`](../packages/framework/src/http), each module's `http.ts`, named in its `module.ts` ([Modules](concepts/modules.md)); the app adds the workflow status route in [`src/app/http/routes.ts`](../src/app/http/routes.ts) | [Running the app](running.md) |
| WebSocket | a message on a connection | see the page | [the WebSocket page](live.md) |
| MCP | a tool call from a model | `tool({ name, input, workflow, respond, writes })` from [`@pure-fp-backend/framework/mcp`](../packages/framework/src/mcp), each module's `mcp.ts`, named in its `module.ts`; the app adds `getWorkflowStatus` in [`src/app/mcp/tools.ts`](../src/app/mcp/tools.ts) | below |
| CLI | an argument list | [`src/app/cli/orders`](../src/app/cli/orders), entry [`src/app/cli/ordersMain.ts`](../src/app/cli/ordersMain.ts) | below |
| Broker consumer | a message from Kafka or RabbitMQ | [`@pure-fp-backend/framework/consumers`](../packages/framework/src/consumers) | [Brokers](brokers.md) |

## The binding pattern

Every binding has the same four parts, so a new interface is a new table, not new logic.

| Part | HTTP | MCP | CLI |
|---|---|---|---|
| Input schema, as a Standard Schema | `routeInput(schema, select)` | `toolInput(schema, select)` | the argument parser |
| The workflow | `placeOrder` | `placeOrder` | `placeOrder` |
| The reply | `respondWith(201)` | `respond` | JSON on stdout and an exit code |
| The workflow id | `Idempotency-Key`, or a fresh id | `idempotencyKey`, or the request id | `--idempotency-key`, or a fresh id |

The input schemas of HTTP and MCP are Standard Schemas, so the framework never sees which library produced them. The example app builds both with Effect Schema from the same `OrderIdSchema`, `OrderLineSchema` and `CancelReasonSchema`, so a valid order id means the same thing on every interface.

Errors reach each interface as values. The workflow returns `err({ tag: "OrderNotFound" })` and the adapter maps the tag to what the interface says: a `404`, an MCP result with `isError: true`, `{"error":"OrderNotFound"}` with exit code 1. A workflow that throws is a crash, and every interface reports it without leaking the message.

## MCP

`createMcpServer({ tools, handlers, policies?, authorize? })` returns a server from the official MCP TypeScript SDK. Connect it to a transport:

```ts
const server = createMcpServer({ tools, handlers })
await server.connect(new StdioServerTransport())
```

The example app does this in [`src/app/mcp/main.ts`](../src/app/mcp/main.ts):

```sh
pnpm mcp                 # stdio, for a client that starts the process
pnpm mcp --http 8787     # Streamable HTTP at http://127.0.0.1:8787/mcp
```

Without `DATABASE_URL` the tools run on in-memory adapters; with it they run on Postgres, the same data the HTTP app serves. The example tools are `getOrder`, `placeOrder`, `cancelOrder` and `getWorkflowStatus` (the last one is `workflows.inspect`).

**Tool input schemas.** The listing needs JSON Schema. A tool's `input` may describe itself through the Standard JSON Schema extension, which Effect Schema supports, and the framework uses that. A tool can instead pass `inputJsonSchema`, which wins. `placeOrder` does, because the schema derived from a number field also lists `"NaN"` and `"Infinity"`, which only confuses a model. Validation always goes through `input`.

**Replies.** `respond` returns `{ content, structuredContent?, isError? }`. The example puts the JSON in `content` as text and in `structuredContent` as an object, and a domain error is `{ "error": "<tag>" }` with `isError: true`, so the model sees what went wrong and can try something else.

**Idempotency.** A tool that writes accepts an optional `idempotencyKey` argument. The workflow id is `mcp:<tool>:key:<key>`, and the runtime derives every generated id and every adapter call's idempotency key from it. A retry with the same key therefore returns the first call's result and places nothing twice. Without a key the id is `mcp:<tool>:<scope>:<request id>`, where the scope is the transport's session id or, with none, the server instance. Request ids alone protect little: a client counts them from the same number in every session, so they must be scoped, and a client that retries a timed-out call usually sends it again under a new request id. Only a key the client chooses makes a retry safe, which is why the tool descriptions ask for one. Keys are shared by everyone who can call the server, so use unguessable ones.

**Authorization.** Whoever is on the other end of a tool call is an untrusted client. Reads are open. A tool declared `writes: true` calls `authorize(context)` before its input is even read, and a denied call returns `isError` and runs nothing. A throwing authorizer denies. The default accepts a call whose bearer token equals the `MCP_WRITE_TOKEN` environment variable (from the transport's `authInfo`, or the `Authorization: Bearer` header over HTTP) and denies every write when the variable is unset. Over stdio there is no per-call credential, so the example server allows writes exactly when `MCP_WRITE_TOKEN` is set in the environment of the process that started it. The HTTP server listens on the loopback interface only and keeps no sessions; put a proxy with real authentication in front before exposing it.

## CLI

[`src/app/cli/ordersMain.ts`](../src/app/cli/ordersMain.ts) runs the same order workflows from a terminal and prints JSON:

```sh
pnpm orders place --line sku-a:2:500 --line sku-b:1:250 --idempotency-key cart-1
pnpm orders get <order id>
pnpm orders cancel <order id> --reason customer
```

Exit codes follow the [debugging CLI](../src/app/cli/main.ts): `0` done, `1` the request could not be done (the JSON says why), `2` bad usage. Set `DATABASE_URL` to work on real orders; without it every invocation has its own empty memory, which is enough to try `place` but not to `get` an order a previous command placed. The debugging commands (`workflow:inspect`, `workflow:replay`) are a separate entry point, `src/app/cli/main.ts`.

## Idempotency and authorization per interface

The workflow id is the unit of idempotency: the same id means the same generated ids and the same adapter idempotency keys, so a repeated run repeats nothing. Each interface decides where the id comes from.

| Interface | Workflow id | Retry-safe when | Who may write |
|---|---|---|---|
| HTTP | `<METHOD> <path> <Idempotency-Key>`, else a fresh id | the client sends `Idempotency-Key` | whatever sits in front of the app |
| WebSocket | see [the WebSocket page](live.md) | | see [the WebSocket page](live.md) |
| MCP | `mcp:<tool>:key:<key>`, else `mcp:<tool>:<scope>:<request id>` | the client sends `idempotencyKey` | `authorize`, by default a bearer token; reads are open |
| CLI | `cli:<command>:key:<key>`, else a fresh id | the operator passes `--idempotency-key` | whoever can run the process and reach the database |
| Broker consumer | derived from the message id | always: a redelivery is the same message | the broker's own access control, since the topic is the contract |

The HTTP id includes the route so one client key used on two routes cannot collide; MCP and the CLI namespace by tool and command for the same reason.
