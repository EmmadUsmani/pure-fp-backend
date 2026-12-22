# Running the application

The application is one program, `main.ts`, that does a different job depending on its **role**. You can run it in one process with no Docker, or as separate processes that share Postgres.

Requires Node 26 and pnpm 10 (see the [README](../README.md#development)).

## In memory, in one process

```sh
pnpm install
pnpm start      # node main.ts --role=all
```

Every store lives in the process and is gone when it exits. The process serves HTTP on `PORT` (default 3000), runs the worker that advances checkouts, and runs the scheduler. No database is needed.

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

## Roles

```sh
node main.ts --role=web|worker|relay|scheduler|all     # the default is all
```

| Role | What it does |
|---|---|
| `web` | Serves HTTP on `PORT`. Routes run as short-lived workflows; the ones that concern a checkout reach it through the workflow store. Stocks the configured SKUs that have never been stocked. |
| `worker` | Runs the durable workflows (the checkout and the maintenance job). It claims instances with a lease, so several workers can share one store, and a worker that dies loses its instances once the lease runs out. |
| `relay` | Publishes the outbox rows (the order and stock events) to the event bus. Until a broker is wired in, the bus only logs each event. |
| `scheduler` | Starts the instance of every cron tick that has come due. The one schedule is `maintenance.cleanupProcessedRequests`, daily at 03:00 UTC, which deletes request-deduplication rows older than seven days. |
| `all` | Every role the configuration supports. Without a database that is `web`, `worker` and `scheduler`. |

A process stops cleanly on `SIGTERM` or `SIGINT`: it stops its loops, finishes the work in flight and closes its databases.

### Configuration

| Variable | Meaning |
|---|---|
| `DATABASE_URL` | The application's Postgres database. Set it to use Postgres for orders, stock, payments and the workflow store. Unset, everything runs in memory and only `--role=all` is allowed. |
| `WORKFLOW_DATABASE_URL` | Where the workflow store lives. Defaults to `DATABASE_URL` (the `workflow` schema of the same database). It needs its own migration: run `pnpm db:migrate` with it as `DATABASE_URL`. |
| `PORT` | The port of the `web` role. Default 3000; 0 picks a free port. |
| `PFB_SEED_STOCK` | `sku=units` pairs, comma separated. Each SKU that has never been stocked is stocked with that many units when the `web` role starts. Default `sku-a=100,sku-b=100`; an empty value seeds nothing. |

## On Postgres

```sh
docker compose up -d db      # postgres:17 on localhost:55432 (user, password and database: pfb)
pnpm db:migrate              # creates the tables and the workflow schema
DATABASE_URL=postgres://pfb:pfb@127.0.0.1:55432/pfb node main.ts --role=all
```

Or run each role as its own process (open one terminal per role) with the same `DATABASE_URL`. They find each other only through the database.

## The compose stack

`docker compose up --build` runs the whole application in containers built from the `Dockerfile`:

| Service | |
|---|---|
| `db` | Postgres, on host port `PFB_DB_PORT` (default 55432). |
| `migrate` | Applies the migrations once, then exits. |
| `web` | The `web` role, on host port `PFB_WEB_PORT` (default 3000). |
| `worker`, `relay`, `scheduler` | One role each. |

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

`pnpm test` needs no Docker. `pnpm test:pg` needs the database from above; the application tests are in `test/pg/app` and the in-memory ones in `test/app/roles`.
