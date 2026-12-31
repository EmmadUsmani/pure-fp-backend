import { randomBytes } from "node:crypto"
import type { Workflow } from "../core/index.pure.ts"
import type { InstanceSummary, WorkflowStore } from "../runtime/index.ts"
import { localOrBearerToken, type Authorize } from "./authorize.ts"
import { detailPage, listPage, messagePage } from "./pages.ts"
import { instanceQuery, parseFilters, type ListFilters } from "./query.ts"
import {
  historyView,
  instanceView,
  positionOf,
  positionView,
  summaryView,
  type InstanceReport,
} from "./view.ts"

export type DashboardOptions = {
  readonly store: WorkflowStore
  /** The code the instances run, for the replay verdict and the workflow names offered as a filter. */
  readonly workflows: readonly Workflow<never, unknown>[]
  /** Where the dashboard is mounted. Default `/dashboard`. */
  readonly basePath?: `/${string}`
  /** Who may use it. Default: connections from this machine, or a request with `Authorization: Bearer $DASHBOARD_TOKEN`. */
  readonly authorize?: Authorize
  /**
   * Show request payloads, results, inputs, outputs and recorded error text. Default false: payloads can hold
   * personal or financial data, so the dashboard shows request types, outcomes, statuses and failure kinds only.
   */
  readonly revealPayloads?: boolean
  /** The clock for lease expiry. Default `Date.now`. */
  readonly now?: () => number
}

export type DashboardRoutes = {
  /** Where it is mounted, without a trailing slash. */
  readonly basePath: string
  /**
   * Answers a request for the dashboard, or `undefined` when the path is not under `basePath`, so the caller can
   * pass it on to the rest of the application. `remoteAddress` is the peer of the connection, when there is one.
   */
  handle(request: Request, remoteAddress?: string): Promise<Response | undefined>
}

const failedPanelSize = 10
const childrenShown = 50

const securityHeaders = (nonce: string): Readonly<Record<string, string>> => ({
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy": `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
})

type Answer = { readonly status: number } & ({ readonly html: string } | { readonly json: unknown })

const respond = (answer: Answer, nonce: string): Response =>
  "html" in answer
    ? new Response(answer.html, { status: answer.status, headers: { ...securityHeaders(nonce), "content-type": "text/html; charset=utf-8" } })
    : Response.json(answer.json, { status: answer.status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } })

/** What a route needs to answer: the options, the parsed URL, the part of the path it captured and a fresh nonce for the inline style and script. */
type Context = {
  readonly options: Required<Pick<DashboardOptions, "store" | "workflows" | "revealPayloads" | "now">>
  readonly basePath: string
  readonly url: URL
  readonly captured: string
  readonly nonce: string
}

const notFound = (context: Context, what: string, wantsJson: boolean): Answer =>
  wantsJson
    ? { status: 404, json: { error: "NotFound", message: what } }
    : { status: 404, html: messagePage("Not found", what, context.basePath, context.nonce) }

const badCursor = (context: Context, wantsJson: boolean): Answer =>
  wantsJson
    ? { status: 400, json: { error: "InvalidCursor" } }
    : { status: 400, html: messagePage("Bad request", "That page link is no longer valid.", context.basePath, context.nonce) }

/** `list`, with a cursor the store rejects reported as `undefined` instead of an exception. */
const listPageOf = async (context: Context, filters: ListFilters) => {
  try {
    return await context.options.store.list(instanceQuery(filters, context.url.searchParams))
  } catch {
    return undefined
  }
}

const summaries = (context: Context, instances: readonly InstanceSummary[]) =>
  instances.map((summary) => summaryView(summary, context.options.revealPayloads))

const listing = async (context: Context): Promise<Answer> => {
  const filters = parseFilters(context.url.searchParams)
  const listed = await listPageOf(context, filters)
  if (listed === undefined) return badCursor(context, false)
  const failed = await context.options.store.list({ status: "failed", limit: failedPanelSize })
  const { revealPayloads } = context.options
  const cursor = context.url.searchParams.get("cursor") ?? undefined
  return {
    status: 200,
    html: listPage(
      {
        basePath: context.basePath,
        filters,
        ...(cursor === undefined || cursor === "" ? {} : { cursor }),
        page: { instances: summaries(context, listed.instances), ...(listed.nextCursor === undefined ? {} : { nextCursor: listed.nextCursor }) },
        failed: { instances: summaries(context, failed.instances), more: failed.nextCursor !== undefined },
        workflowNames: [...new Set(context.options.workflows.map(({ name }) => name))].sort(),
        revealPayloads,
      },
      context.nonce,
    ),
  }
}

const listingJson = async (context: Context): Promise<Answer> => {
  const listed = await listPageOf(context, parseFilters(context.url.searchParams))
  if (listed === undefined) return badCursor(context, true)
  return {
    status: 200,
    json: { instances: summaries(context, listed.instances), ...(listed.nextCursor === undefined ? {} : { nextCursor: listed.nextCursor }) },
  }
}

const report = async (context: Context, id: string): Promise<InstanceReport | undefined> => {
  const { store, workflows, revealPayloads, now } = context.options
  const loaded = await store.load(id)
  if (loaded === undefined) return undefined
  const children = await store.list({ idPrefix: `${id}/`, limit: childrenShown })
  const ownChildren = children.instances.filter(({ parentId }) => parentId === id)
  return {
    instance: instanceView(loaded.instance, revealPayloads, now()),
    children: summaries(context, ownChildren),
    moreChildren: children.nextCursor !== undefined,
    history: historyView(loaded.history, revealPayloads),
    position: positionView(positionOf(workflows, loaded.instance, loaded.history), revealPayloads),
    payloadsRevealed: revealPayloads,
  }
}

const detail = async (context: Context): Promise<Answer> => {
  const found = await report(context, context.captured)
  if (found === undefined) return notFound(context, `No workflow instance with id "${context.captured}".`, false)
  return { status: 200, html: detailPage(found, context.basePath, context.options.now(), context.nonce) }
}

const detailJson = async (context: Context): Promise<Answer> => {
  const found = await report(context, context.captured)
  return found === undefined ? notFound(context, `No workflow instance with id "${context.captured}".`, true) : { status: 200, json: found }
}

/** One page or JSON of the dashboard; `matches` gives the part of the path it captured (an instance id, or "") or `undefined` for another path. */
type DashboardRoute = {
  readonly matches: (path: string) => string | undefined
  readonly answer: (context: Context) => Promise<Answer>
}

const exactly = (expected: string) => (path: string): string | undefined => (path === expected ? "" : undefined)

const decoded = (text: string): string | undefined => {
  try {
    return decodeURIComponent(text)
  } catch {
    return undefined
  }
}

const under = (prefix: string) => (path: string): string | undefined =>
  path.startsWith(prefix) && path.length > prefix.length ? decoded(path.slice(prefix.length)) : undefined

const routeTable: readonly DashboardRoute[] = [
  { matches: exactly("/"), answer: listing },
  { matches: exactly("/api/instances"), answer: listingJson },
  { matches: under("/api/instances/"), answer: detailJson },
  { matches: under("/instances/"), answer: detail },
]

/** The path below the mount point (`/` for the mount point itself), or `undefined` for a path that is not the dashboard's. */
const relativePath = (basePath: string, pathname: string): string | undefined => {
  if (pathname === basePath) return "/"
  return pathname.startsWith(`${basePath}/`) ? pathname.slice(basePath.length) : undefined
}

const forbidden: Answer = { status: 403, json: { error: "Forbidden", message: "Connect from this machine, or send Authorization: Bearer <DASHBOARD_TOKEN>." } }

/**
 * A read-only web page, and the same data as JSON, over the workflow store: a filterable listing of instances with a
 * section for failed ones, and a detail page per instance with its history as a timeline and what replaying it says
 * comes next. Mount it next to the application's routes (`DashboardRoutes.handle` answers `undefined` for any other path).
 */
export const dashboardRoutes = ({
  store,
  workflows,
  basePath = "/dashboard",
  authorize = localOrBearerToken(process.env["DASHBOARD_TOKEN"]),
  revealPayloads = false,
  now = Date.now,
}: DashboardOptions): DashboardRoutes => {
  const mount = basePath.replace(/\/+$/, "")
  const options = { store, workflows, revealPayloads, now }
  return {
    basePath: mount,
    handle: async (request, remoteAddress) => {
      const url = new URL(request.url)
      const path = relativePath(mount, url.pathname)
      if (path === undefined) return undefined
      const nonce = randomBytes(16).toString("base64")
      if (!(await authorize({ request, ...(remoteAddress === undefined ? {} : { remoteAddress }) }))) return respond(forbidden, nonce)
      if (request.method !== "GET") {
        return Response.json({ error: "MethodNotAllowed" }, { status: 405, headers: { allow: "GET" } })
      }
      const [match] = routeTable.flatMap((route) => {
        const captured = route.matches(path)
        return captured === undefined ? [] : [{ route, captured }]
      })
      const context = { options, basePath: mount, url, captured: match?.captured ?? "", nonce }
      if (match === undefined) return respond(notFound(context, "There is no such page.", path.startsWith("/api/")), nonce)
      return respond(await match.route.answer(context), nonce)
    },
  }
}
