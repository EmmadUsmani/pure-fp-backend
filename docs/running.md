# Running the application

The application is one program, `src/app/main.ts`, that does a different job depending on its **role**. You can run it in one process with no Docker, or as separate processes that share Postgres.

Requires Node 26 and pnpm 10 (see the [README](../README.md#development)).

## In memory, in one process

```sh
pnpm install
pnpm start      # node src/app/main.ts --role=all
```

Every store lives in the process and is gone when it exits. The process serves HTTP and the live order socket on `PORT` (default 3000), serves MCP on `MCP_PORT` (default 3001), runs the worker that advances checkouts, and runs the scheduler. No database is needed.

A tour with `curl`:

```sh
# Place an order. A durable checkout starts for it: it reserves stock, then waits up to 30 minutes for the payment.
curl -s -X POST localhost:3000/orders -H 'content-type: application/json' \
  -d '{"lines":[{"sku":"sku-a","quantity":2,"unitPriceCents":500}]}'

# Where is the checkout? Its status, what it waits for and the steps recorded so far.
curl -s localhost:3000/workflows/checkout:<order id>

# The payment provider tells us the customer approved the payment. The checkout wakes up, captures it and marks the order paid.
curl -s -X POST localhost:3000/payments/webhook -H 'content-type: application/json' \
  -d '{"orderId":"<order id>","authorizationId":"auth-1"}'

curl -s localhost:3000/orders/<order id>                      # status: paid
curl -s -X POST localhost:3000/orders/<order id>/cancel \
  -H 'content-type: application/json' -d '{"reason":"customer"}'  # while the checkout waits: cancels and releases the stock
```

The fake payment provider approves every authorization except one whose id starts with `decline`, which it refuses. A refused payment cancels the order and releases its stock.

### Live order status

Open a WebSocket to `ws://localhost:3000/orders/live`, subscribe to an order and watch it change. Node 26 has a WebSocket client built in:

```sh
node -e '
const socket = new WebSocket("ws://127.0.0.1:3000/orders/live")
socket.onopen = () => socket.send(JSON.stringify({ type: "subscribe", orderId: process.argv[1] }))
socket.onmessage = ({ data }) => console.log(data)
' <order id>
```

You get the order's snapshot, then an `event` for each change (the worker reserving the stock, the payment webhook, a cancel), each with the order's version. A `{ "type": "cancel", "orderId": …, "reason": "customer" }` frame cancels the order, like the HTTP route. The messages are in [Live order status over WebSocket](live.md).

In memory every save is reported to the socket, whichever role made it. On Postgres the events come from Kafka (see [On Postgres](#on-postgres)).

### Workflow dashboard

`http://localhost:3000/dashboard` (on the `web` role's port) lists the workflow instances, highlights failed ones and shows each instance's history and what replaying it says comes next ([The workflow dashboard](dashboard.md)). It is read-only and open to connections from the same machine; set `DASHBOARD_TOKEN` to let a remote caller in with `Authorization: Bearer <token>`. Payloads are hidden unless `DASHBOARD_REVEAL_PAYLOADS=true`.

### MCP

The `mcp` role serves the order tools over [Streamable HTTP](interfaces.md#mcp) at `http://127.0.0.1:3001/mcp` (`MCP_PORT`), on the same data as the `web` role. In memory it is part of `all`. Reads are open; the tools that write (`placeOrder`, `cancelOrder`) are denied unless the request carries `Authorization: Bearer <MCP_WRITE_TOKEN>`:

```sh
MCP_WRITE_TOKEN=s3cret pnpm start
curl -s localhost:3001/mcp -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

It listens on the loopback interface (`MCP_HOST`, default `127.0.0.1`), because anyone who can reach it can read orders. Put a proxy with real authentication in front before exposing it.

## Roles

```sh
node src/app/main.ts --role=web|worker|relay|scheduler|consumer|mcp|all     # the default is all
```

| Role | What it does |
|---|---|
| `web` | Serves HTTP on `PORT`, the live order socket at `/orders/live` and the workflow dashboard at `/dashboard`. Routes run as short-lived workflows; the ones that concern a checkout reach it through the workflow store. Stocks the configured SKUs that have never been stocked. On Postgres the socket's events come from Kafka (`KAFKA_BROKERS`); without Kafka it serves snapshots and no changes. |
| `worker` | Runs the durable workflows (the checkout and the maintenance job). It claims instances with a lease, so several workers can share one store, and a worker that dies loses its instances once the lease runs out. |
| `relay` | Publishes the outbox rows (the order and stock events) to the event bus: Kafka when `KAFKA_BROKERS` is set, otherwise it only logs each event. |
| `scheduler` | Starts the instance of every cron tick that has come due. The one schedule is `maintenance.cleanupProcessedRequests`, daily at 03:00 UTC, which deletes request-deduplication rows older than seven days. |
| `consumer` | Needs `KAFKA_BROKERS`. Places an order for each `cart.checked_out` event and, with `RABBITMQ_URL`, marks an order shipped for each warehouse event (see [Brokers](brokers.md)). |
| `mcp` | Serves the MCP tools over Streamable HTTP on `MCP_PORT` (default 3001). Needs `DATABASE_URL`: without a database MCP runs inside `all`, sharing its memory. |
| `all` | Every role the configuration supports. Without a database that is `web`, `worker`, `scheduler` and `mcp`. On Postgres, `mcp` is a role of its own and `all` does not start it. |

A process stops cleanly on `SIGTERM` or `SIGINT`: it stops its loops, finishes the work in flight and closes its databases.

### Configuration

| Variable | Meaning |
|---|---|
| `DATABASE_URL` | The application's Postgres database. Set it to use Postgres for orders, stock, payments and the workflow store. Unset, everything runs in memory and only `--role=all` is allowed. |
| `WORKFLOW_DATABASE_URL` | Where the workflow store lives. Defaults to `DATABASE_URL` (the `workflow` schema of the same database). It needs its own migration: run `pnpm db:migrate` with it as `DATABASE_URL`. |
| `PORT` | The port of the `web` role. Default 3000; 0 picks a free port. |
| `MCP_PORT` | The port of the `mcp` role. Default 3001; 0 picks a free port. |
| `MCP_HOST` | The interface the `mcp` role listens on. Default `127.0.0.1`; a container that publishes the port needs `0.0.0.0`. |
| `MCP_WRITE_TOKEN` | The bearer token that allows the MCP tools that write. Unset, they are denied. |
| `KAFKA_BROKERS` | Comma-separated `host:port` brokers. The relay publishes the outbox to Kafka, the `consumer` role reads from it, and the `web` role's live socket reads `order.events`. Unset, the relay only logs. |
| `RABBITMQ_URL` | The RabbitMQ broker the `consumer` role also reads the warehouse's shipments from. |
| `PFB_SEED_STOCK` | `sku=units` pairs, comma separated. Each SKU that has never been stocked is stocked with that many units when the `web` role starts. Default `sku-a=100,sku-b=100`; an empty value seeds nothing. |

## On Postgres

```sh
docker compose up -d db      # postgres:17 on localhost:55432 (user, password and database: pfb)
pnpm db:migrate              # creates the tables and the workflow schema
DATABASE_URL=postgres://pfb:pfb@127.0.0.1:55432/pfb node src/app/main.ts --role=all
```

Or run each role as its own process (open one terminal per role) with the same `DATABASE_URL`. They find each other only through the database.

The live socket needs Kafka to hear about changes, because the process that saves an order is not the process that holds the sockets:

```sh
docker compose up -d kafka   # localhost:59092
export DATABASE_URL=postgres://pfb:pfb@127.0.0.1:55432/pfb KAFKA_BROKERS=localhost:59092
node src/app/main.ts --role=web &    # reads order.events in a consumer group of its own
node src/app/main.ts --role=worker &
node src/app/main.ts --role=relay &  # publishes the outbox to order.events
node src/app/main.ts --role=mcp      # MCP on 3001, MCP_WRITE_TOKEN allows writes
```

Without `KAFKA_BROKERS`, Postgres mode has no live events: the `web` role's socket still sends each order's snapshot and still runs a cancel, but reports no changes.

## The compose stack

`docker compose up --build` runs the whole application in containers built from the `Dockerfile`:

| Service | |
|---|---|
| `db` | Postgres, on host port `PFB_DB_PORT` (default 55432). |
| `migrate` | Applies the migrations once, then exits. |
| `web` | The `web` role, on host port `PFB_WEB_PORT` (default 3000), live socket included. |
| `mcp` | The `mcp` role, on host port `PFB_MCP_PORT` (default 3001), published on the loopback interface only. `MCP_WRITE_TOKEN` from your environment is its write token. |
| `worker`, `relay`, `scheduler` | One role each. |
| `kafka`, `rabbitmq`, `consumer`, `cart` | The brokers and the consumers described in [Brokers](brokers.md). The `web` service waits for Kafka. |

Every role waits for the database to be healthy and the migration to have finished. `docker compose down -v` removes the stack and its data.

## The crash-and-resume demo

```sh
node scripts/demo-crash-resume.mjs         # add --keep to leave the stack running
```

It needs Docker. It starts the stack as the compose project `pfb-demo` (Postgres on host port 55433 and the web role on a free port, so it does not touch a development database), then:

1. places an order and waits until the checkout has reserved the stock and is waiting for the payment;
2. kills the worker (`docker compose kill worker`): the order stays reserved and the checkout stays parked, because everything it knows is in Postgres;
3. starts the worker again, which is a new process that remembers nothing;
4. posts the payment webhook and waits for the order to be paid;
5. prints the checkout's history and the charges table, and checks that the stock was reserved once, the payment was captured once and exactly one charge exists.

The same recovery is tested without Docker in the Postgres suite (`pnpm test:pg`): a worker dies right after the payment was captured but before the step was recorded, and a second worker takes over once the lease runs out. It replays the history, asks the payment provider again with the same idempotency key, and gets the first charge back, so the customer is charged once.

## Tests

`pnpm test` needs no Docker. `pnpm test:pg` needs the database from above; the application tests are in `src/app/roles` as `*.pg.test.ts` files, next to the in-memory ones. `pnpm test:brokers` also needs Kafka and RabbitMQ (`docker compose up -d db kafka rabbitmq`), and covers an order saved in Postgres reaching a subscribed socket through the relay and Kafka.
