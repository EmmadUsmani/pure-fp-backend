// Crash and resume: a checkout survives its worker being killed.
//
//   node scripts/demo-crash-resume.mjs [--keep]
//
// Needs Docker. Brings the stack up as the compose project `pfb-demo` (Postgres on host port 55433 and the
// web role on a free port, so it never collides with a development database), places an order, kills the
// worker while the checkout waits for the payment, restarts it, pays, and shows that every step happened once.
// The stack is removed at the end unless `--keep` is given.

import { spawnSync } from "node:child_process"
import { createServer } from "node:net"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))
const project = "pfb-demo"
const dbPort = 55433
const keep = process.argv.includes("--keep")

const lines = [
  { sku: "sku-a", quantity: 2, unitPriceCents: 500 },
  { sku: "sku-b", quantity: 1, unitPriceCents: 250 },
]

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))

const say = (message = "") => console.log(message)
const heading = (message) => say(`\n== ${message}`)

const webPort = await freePort()
const base = `http://127.0.0.1:${webPort}`
const env = { ...process.env, PFB_DB_PORT: String(dbPort), PFB_WEB_PORT: String(webPort) }

/** Runs `docker compose` in the `pfb-demo` project; a failure stops the demo with docker's own output. */
const compose = (...args) => {
  const run = spawnSync("docker", ["compose", "-p", project, ...args], { cwd: root, env, encoding: "utf8" })
  if (run.status !== 0) throw new Error(`docker compose ${args.join(" ")} failed:\n${run.stdout}${run.stderr}`)
  return run.stdout
}

const request = async (method, path, body) => {
  const response = await fetch(`${base}${path}`, {
    method,
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  })
  return { status: response.status, body: await response.json() }
}

/** Polls `read` until `done` accepts its answer; fails after `seconds`. */
const waitUntil = async (what, read, done, seconds = 90) => {
  const deadline = Date.now() + seconds * 1000
  for (;;) {
    const value = await read().catch(() => undefined)
    if (value !== undefined && done(value)) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await sleep(500)
  }
}

const checkoutOf = async (orderId) => (await request("GET", `/workflows/checkout:${orderId}`)).body
const orderOf = async (orderId) => (await request("GET", `/orders/${orderId}`)).body

const typesOf = (steps) => steps.flatMap((step) => step.items ?? [step.type])
const count = (steps, type) => typesOf(steps).filter((candidate) => candidate === type).length

/** The steps recorded before / after the checkout was woken by the payment. */
const beforePayment = (steps) => steps.slice(0, steps.findIndex((step) => step.type === "framework/AwaitAny"))
const afterPayment = (steps) => steps.slice(steps.findIndex((step) => step.type === "framework/AwaitAny") + 1)

const printHistory = (checkout) => {
  say(`   checkout:  status=${checkout.status}${checkout.waitingForSignals ? `, waiting for ${checkout.waitingForSignals.join(" or ")}` : ""}`)
  say(`   history:   ${checkout.historyLength} recorded steps`)
  for (const step of checkout.steps) say(`     ${step.path.padStart(2)}  ${step.type}${step.items ? `  [${step.items.join(", ")}]` : ""}`)
}

const check = (condition, message) => {
  if (!condition) throw new Error(`demo check failed: ${message}`)
  say(`   ok: ${message}`)
}

const teardown = () => {
  if (keep) {
    say(`\nLeft running (--keep): web ${base}, Postgres 127.0.0.1:${dbPort}. Remove it with:`)
    say(`  PFB_DB_PORT=${dbPort} docker compose -p ${project} down -v`)
    return
  }
  heading("Tearing the stack down")
  compose("down", "-v")
  say("   removed the pfb-demo containers, network and volume")
}

try {
  heading("Starting the stack (project pfb-demo)")
  say(`   Postgres on ${dbPort}, web on ${webPort}; building the image on the first run`)
  compose("down", "-v")
  compose("up", "-d", "--build")
  await waitUntil("the web role", () => request("GET", "/orders/none"), (reply) => reply.status === 404)
  say("   web, worker, relay and scheduler are up")

  heading("1. Place an order")
  const placed = await request("POST", "/orders", { lines })
  const orderId = placed.body.id
  say(`   POST /orders -> ${placed.status}, order ${orderId}, ${placed.body.totalCents} cents, status ${placed.body.status}`)

  heading("2. Wait for the checkout to reserve stock and park on the payment")
  const parked = await waitUntil(
    "the checkout to wait for payment",
    () => checkoutOf(orderId),
    (checkout) => checkout.status === "waiting" && count(checkout.steps, "inventory/Save") === lines.length,
  )
  printHistory(parked)
  const reservedBefore = await orderOf(orderId)
  say(`   order:     status=${reservedBefore.status}, holds ${reservedBefore.holdIds.join(", ")}`)

  heading("3. Kill the worker")
  say("   docker compose kill worker")
  compose("kill", "worker")
  const whileDown = await checkoutOf(orderId)
  const orderWhileDown = await orderOf(orderId)
  say(`   order is ${orderWhileDown.status} (stock held, nothing charged) and the checkout is parked: ${whileDown.status}, ${whileDown.historyLength} steps in Postgres`)
  check(orderWhileDown.status === "reserved", "the order is reserved while the worker is dead")
  check(whileDown.status === "waiting", "the checkout is parked, not lost")

  heading("4. Start the worker again")
  compose("start", "worker")
  say("   docker compose start worker (a new process: it knows nothing but what is in Postgres)")

  heading("5. The payment provider calls the webhook")
  const webhook = await request("POST", "/payments/webhook", { orderId, authorizationId: "auth-demo-1" })
  say(`   POST /payments/webhook -> ${webhook.status} ${JSON.stringify(webhook.body)}`)

  heading("6. Wait for the order to be paid")
  const paid = await waitUntil("the order to be paid", () => orderOf(orderId), (order) => order.status === "paid")
  say(`   order ${paid.id}: status=${paid.status}, charge ${paid.chargeId}`)

  heading("7. The checkout's history: each step happened once")
  const finished = await checkoutOf(orderId)
  printHistory(finished)
  const charges = compose("exec", "-T", "db", "psql", "-U", "pfb", "-d", "pfb", "-At", "-F", " | ", "-c",
    "select charge_id, authorization_id, amount_cents, coalesce(refunded_at::text, 'not refunded') from payment_charges").trim()
  say("   payment_charges (charge | authorization | cents | refunded):")
  for (const row of charges.split("\n").filter(Boolean)) say(`     ${row}`)

  say()
  check(finished.status === "completed" && finished.output?.ok === true, "the checkout completed successfully")
  check(count(beforePayment(finished.steps), "inventory/Save") === lines.length, `stock was reserved once per line (${lines.length} saves before the payment wait, none repeated after the restart)`)
  check(count(afterPayment(finished.steps), "inventory/Save") === lines.length, `each hold was committed once, after the capture`)
  check(count(finished.steps, "payments/Capture") === 1, "the payment was captured exactly once")
  check(charges.split("\n").filter(Boolean).length === 1, "Postgres holds exactly one charge")
  check(charges.includes(paid.chargeId), "the order carries that charge")
} catch (thrown) {
  console.error(`\n${thrown instanceof Error ? thrown.message : thrown}`)
  process.exitCode = 1
} finally {
  try {
    teardown()
  } catch (thrown) {
    console.error(thrown instanceof Error ? thrown.message : thrown)
    process.exitCode = 1
  }
}
