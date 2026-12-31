# The workflow dashboard

A read-only web page over the workflow store. It lists workflow instances, filters them, puts the failed ones up front, and shows the history of one instance as a timeline together with what replaying that history says comes next. It is the browser version of `workflow:inspect`, and it comes with the same data as JSON for scripts.

The application's `web` role serves it at `/dashboard`, in memory and on Postgres. With the app running (`pnpm start`), open <http://localhost:3000/dashboard>.

## What you see

- **The listing**, `GET /dashboard`: one row per instance, most recently updated first, with its status, workflow name and version, run number, how many steps its current run has recorded, and what it waits for (a signal, a timer, a deadline). Status chips, a status select, a workflow name and an instance-id prefix filter the list, and *Older* pages back through it. It is a plain HTML page with plain links and a plain form, so everything works with JavaScript off; the script only applies a filter as soon as the select changes and adds *Expand all* to the timeline.
- **Failed instances**, at the top of the listing: each with the kind of failure and what it usually means. `nonDeterminism` is highlighted, because it is the one that needs a person: the workflow code no longer yields the requests the instance recorded, usually because the code changed without a new version. The other kinds are `historyTooLong`, `unregisteredWorkflow`, `workflowThrew` and `other`.
- **One instance**, `GET /dashboard/instances/:id`: its summary, what it waits for, the lease (who holds it, until when, and whether that is still live), its parent and children as links, and the history of the current run as a timeline. Each step shows its path, the request type, and whether the answer was `ok` or `err`. Below the summary sits the replay verdict: the request the workflow would ask for next, that the recorded history completes it, or where and why replay diverges.
- **JSON**: `GET /dashboard/api/instances` (the same `status`, `name`, `idPrefix`, `limit` and `cursor` parameters as the page; the answer has `instances` and, when there is more, `nextCursor`) and `GET /dashboard/api/instances/:id` (the instance, its children, its history and the replay verdict).

The page is one self-contained document: inline style and script, no fonts, images or scripts from anywhere else, and a content security policy that allows nothing but its own inline style and script.

It never writes. Anything but `GET` is answered `405`.

## Payloads are hidden by default

A request's payload, its result, an instance's input and output, and the text of a recorded failure can hold personal or financial data: order lines, card references, addresses. The dashboard is meant to be left open to the people who run the service, which is a wider group than the people who may see customer data. So by default it shows only what identifies the shape of the work: request types, step paths, `ok` or `err`, statuses, timestamps, the kind of a failure and the types on both sides of a divergence. Where a payload would be, the page says it is hidden.

To show them, set `revealPayloads: true` (the app reads `DASHBOARD_REVEAL_PAYLOADS=true`). Each payload then appears as a one-line preview, cut at 100 characters, with the whole value pretty-printed behind a disclosure and cut at 10,000. If the workflow store encrypts its payloads with a codec, revealing them shows the decrypted values, so treat the switch as a decision about who may read the data, not as a debugging toggle.

## Who may use it

The default allows a connection from the machine the server runs on (loopback), and any request that carries `Authorization: Bearer <token>` where the token is the `DASHBOARD_TOKEN` environment variable. Everything else gets `403`. With no `DASHBOARD_TOKEN`, only local connections get in. A browser cannot add a bearer header by itself, so reach a remote dashboard through a tool that can, or a proxy that adds it.

Two cases need more than the default:

- A reverse proxy on the same machine makes every request arrive from loopback, so the "local" rule would let everyone through. Give such a deployment its own `authorize`.
- A request handed to `handle` without a socket, as a test does, has no address and counts as remote.

`authorize` receives the request and, when the server knows it, the peer's address, and answers `true` or `false` (or a promise of one):

```ts
dashboardRoutes({
  store,
  workflows,
  authorize: ({ request }) => request.headers.get("x-staff") === "yes",
})
```

`localOrBearerToken(token)` is the default rule as a function, for composing with your own.

## Using it in another application

```ts
import { dashboardRoutes } from "@pure-fp-backend/framework/dashboard"

const dashboard = dashboardRoutes({
  store: workflowStore, // any WorkflowStore
  workflows: [checkout, cleanup], // the code the instances run, for the replay verdict
  basePath: "/dashboard", // the default
  revealPayloads: false, // the default
})

const response = await dashboard.handle(request, remoteAddress) // undefined for any other path
```

`handle` answers `undefined` for a path outside `basePath`, so you can try it first and pass the request on. The framework's `createApp` serves workflow routes that answer JSON, and the dashboard answers HTML and needs the request headers and the peer's address, so it is not one of those routes. It is mounted as a raw handler instead: `createApp(routes, { fetchHandlers: [(request, { remoteAddress }) => dashboard.handle(request, remoteAddress)] })`. Raw handlers are plain Fetch API functions tried in order before the route table, for any method and path; one that answers `undefined` leaves the request to the next handler and then to the routes. Through `listen` they get the connection's real address, so the default local rule works; through `fetch` there is no connection and `remoteAddress` is `undefined`. The example application (`src/app/roles/roles.ts`) mounts it this way, so the dashboard, the routes and the live socket share the one listener.

The `workflows` list is what the replay verdict runs against: it finds the exact version the instance started with. An instance whose workflow is not in the list still shows its history, and the verdict says there is no code to replay with.

## What it reads

The listing is `WorkflowStore.list`, a method every store implements:

```ts
list(query: { status?; name?; idPrefix?; limit; cursor? }): Promise<{ instances: InstanceSummary[]; nextCursor? }>
```

An `InstanceSummary` is the id, name, version, status, run number, the time it last changed (`updatedAtEpochMillis`), the length of the current run's history, and the waiting state, error and parent when there are any. Results come newest first, ties broken by id. Paging is by keyset: a cursor remembers the last row of the page, so an instance that does not change while you page is listed exactly once, and one that does may be skipped or seen twice. The Postgres store sorts on a new index, `(updated_at, id)`, added by a framework migration. An instance counts as updated when it is created, claimed by a worker, given a status, or continued as new, not on every recorded step.

The detail page is `load` for the instance and its history, `list` with the id plus `/` as a prefix for its children (a child's id is its parent's id, a slash and the step path), and `replay` for the verdict.

Failures are told apart by the text the worker records when it cannot replay an instance, so a failure it records in some other words shows up as `other`.
