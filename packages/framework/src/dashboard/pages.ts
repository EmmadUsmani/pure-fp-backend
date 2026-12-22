import { formatWaiting } from "../cli/format.ts"
import type { InstanceStatus } from "../runtime/index.ts"
import { failureMeaning, type FailureKind } from "./failures.ts"
import { html, raw, type Markup } from "./html.ts"
import { defaultLimit, queryString, statuses, type ListFilters } from "./query.ts"
import { script } from "./script.ts"
import { styles } from "./styles.ts"
import type { HistoryEntryView, InstanceReport, SummaryView, ValueView } from "./view.ts"

const timestamp = (epochMillis: number): string => `${new Date(epochMillis).toISOString().slice(0, 19).replace("T", " ")} UTC`

const layout = (title: string, body: Markup, nonce: string): string =>
  html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style nonce="${nonce}">${raw(styles)}</style>
</head>
<body>
<main>
${body}
</main>
<script nonce="${nonce}">${raw(script)}</script>
</body>
</html>
`.text

const statusChip = (status: InstanceStatus): Markup => html`<span class="chip s-${status}">${status}</span>`

const kindChip = (kind: FailureKind): Markup => html`<span class="chip k-${kind}">${kind}</span>`

const instanceHref = (basePath: string, id: string): string => `${basePath}/instances/${encodeURIComponent(id)}`

const instanceLink = (basePath: string, id: string): Markup => html`<a class="mono" href="${instanceHref(basePath, id)}">${id}</a>`

const waitingOrFailure = (summary: SummaryView): Markup => {
  if (summary.failure !== undefined) return html`${kindChip(summary.failure.kind)} ${summary.error === undefined ? "" : summary.error}`
  return summary.waiting === undefined ? html`<span class="muted">-</span>` : html`${formatWaiting(summary.waiting)}`
}

const instanceRow = (basePath: string, summary: SummaryView): Markup => html`<tr>
<td>${timestamp(summary.updatedAtEpochMillis)}</td>
<td>${statusChip(summary.status)}</td>
<td>${summary.name} <span class="muted">v${summary.version}</span></td>
<td class="id">${instanceLink(basePath, summary.id)}</td>
<td>${summary.runNumber}</td>
<td>${summary.historyLength}</td>
<td>${waitingOrFailure(summary)}</td>
</tr>`

export type ListModel = {
  readonly basePath: string
  readonly filters: ListFilters
  /** The cursor this page was reached with; absent on the newest page. */
  readonly cursor?: string
  readonly page: { readonly instances: readonly SummaryView[]; readonly nextCursor?: string }
  readonly failed: { readonly instances: readonly SummaryView[]; readonly more: boolean }
  readonly workflowNames: readonly string[]
  readonly revealPayloads: boolean
}

const statusChips = ({ basePath, filters }: ListModel): Markup => {
  const chip = (label: string, status: InstanceStatus | undefined): Markup => html`<a class="chip${status === filters.status ? " active" : ""}" href="${basePath}${queryString({ ...filters, status })}">${label}</a>`
  return html`<nav class="chips" aria-label="Status">${chip("all", undefined)}${statuses.map((status) => chip(status, status))}</nav>`
}

const filterForm = ({ basePath, filters, workflowNames }: ListModel): Markup => html`<form class="filters" method="get" action="${basePath}">
<label>Status
<select name="status"><option value="">any</option>${statuses.map((status) => html`<option value="${status}"${status === filters.status ? raw(" selected") : ""}>${status}</option>`)}</select>
</label>
<label>Workflow
<input name="name" list="workflow-names" value="${filters.name ?? ""}" placeholder="any" autocomplete="off">
<datalist id="workflow-names">${workflowNames.map((name) => html`<option value="${name}">`)}</datalist>
</label>
<label>Instance id starts with
<input name="idPrefix" value="${filters.idPrefix ?? ""}" placeholder="checkout:" autocomplete="off">
</label>
<input type="hidden" name="limit" value="${filters.limit}">
<button type="submit">Filter</button>
<a href="${basePath}">Reset</a>
</form>`

const failedPanel = ({ basePath, failed, revealPayloads }: ListModel): Markup => {
  if (failed.instances.length === 0) return html`<section class="panel"><h2>Failed instances</h2><p class="muted">None: no instance has failed.</p></section>`
  const count = `${failed.instances.length}${failed.more ? "+" : ""}`
  return html`<section class="panel failed" id="failed">
<h2>Failed instances (${count}), newest first</h2>
${failed.instances.map(
  (summary) => html`<div class="failure">
${kindChip(summary.failure?.kind ?? "other")} ${instanceLink(basePath, summary.id)} <span class="muted">${summary.name} v${summary.version}, ${timestamp(summary.updatedAtEpochMillis)}, ${summary.historyLength} recorded steps</span>
<div class="muted">${failureMeaning[summary.failure?.kind ?? "other"]}</div>
${revealPayloads && summary.error !== undefined ? html`<div class="mono">${summary.error}</div>` : ""}
</div>`,
)}
${failed.more ? html`<p><a href="${basePath}${queryString({ status: "failed", limit: defaultLimit })}">All failed instances</a></p>` : ""}
</section>`
}

const pager = ({ basePath, filters, cursor, page }: ListModel): Markup =>
  html`<div class="pager">${cursor === undefined ? "" : html`<a href="${basePath}${queryString(filters)}">Newest</a>`}${page.nextCursor === undefined ? "" : html`<a rel="next" href="${basePath}${queryString(filters, page.nextCursor)}">Older</a>`}</div>`

export const listPage = (model: ListModel, nonce: string): string => {
  const { page, basePath } = model
  return layout(
    "Workflow instances",
    html`<h1>Workflow instances</h1>
<p class="sub">Read-only. ${model.revealPayloads ? "Payloads are shown." : "Request types and statuses only: payloads are hidden."} <a href="${basePath}/api/instances${queryString(model.filters)}">JSON</a></p>
${failedPanel(model)}
<section class="panel">
${statusChips(model)}
${filterForm(model)}
${page.instances.length === 0
  ? html`<p class="muted">No instances match.</p>`
  : html`<table>
<thead><tr><th>Updated</th><th>Status</th><th>Workflow</th><th>Instance</th><th>Run</th><th>Steps</th><th>Waiting for / failure</th></tr></thead>
<tbody>${page.instances.map((summary) => instanceRow(basePath, summary))}</tbody>
</table>`}
${pager(model)}
</section>`,
    nonce,
  )
}

const valueDetails = (label: string, value: ValueView): Markup => html`<details class="value"><summary>${label}: <span class="mono">${value.preview}</span></summary><pre>${value.full}</pre></details>`

const stepRow = ({ index, path, requestType, outcome, payload, result }: HistoryEntryView): Markup => html`<li class="${outcome === "-" ? "" : outcome}">
<div class="step-head"><span class="idx mono">#${index}</span><code>${path}</code><strong>${requestType}</strong><span class="chip o-${outcome === "-" ? "other" : outcome}">${outcome}</span></div>
${payload === undefined ? "" : valueDetails("request", payload)}
${result === undefined ? "" : valueDetails("result", result)}
</li>`

const verdictBanner = ({ position }: InstanceReport): Markup => {
  const style = position.tag === "next" || position.tag === "done" ? "info" : "err"
  return html`<div class="banner ${style}"><strong>Replay</strong>: ${position.summary}${position.detail === undefined ? "" : valueDetails("detail", position.detail)}</div>`
}

const detailFacts = ({ instance, children, moreChildren }: InstanceReport, basePath: string, nowEpochMillis: number): Markup => html`<dl class="facts">
<dt>Workflow</dt><dd>${instance.name} <span class="muted">version ${instance.version}, run ${instance.runNumber}</span></dd>
<dt>Waiting for</dt><dd>${formatWaiting(instance.waiting)}</dd>
<dt>Lease</dt><dd>${instance.lease === undefined ? "none" : html`${instance.lease.owner} until ${timestamp(instance.lease.untilEpochMillis)} <span class="muted">(${instance.lease.live ? "live" : "expired"} at ${timestamp(nowEpochMillis)})</span>`}</dd>
<dt>Parent</dt><dd>${instance.parentId === undefined ? "none" : instanceLink(basePath, instance.parentId)}</dd>
<dt>Children</dt><dd>${children.length === 0 ? "none" : html`${children.map((child) => html`<div>${instanceLink(basePath, child.id)} ${statusChip(child.status)}</div>`)}${moreChildren ? html`<div class="muted">and more</div>` : ""}`}</dd>
${instance.input === undefined ? "" : html`<dt>Input</dt><dd>${valueDetails("input", instance.input)}</dd>`}
${instance.output === undefined ? "" : html`<dt>Output</dt><dd>${valueDetails("output", instance.output)}</dd>`}
${instance.error === undefined ? "" : html`<dt>Error</dt><dd class="mono">${instance.error}</dd>`}
</dl>`

export const detailPage = (report: InstanceReport, basePath: string, nowEpochMillis: number, nonce: string): string => {
  const { instance, history, payloadsRevealed } = report
  return layout(
    `${instance.name} ${instance.id}`,
    html`<p><a href="${basePath}">All instances</a></p>
<h1>${instance.name} ${statusChip(instance.status)}</h1>
<p class="sub mono">${instance.id} <a href="${basePath}/api/instances/${encodeURIComponent(instance.id)}">JSON</a></p>
${instance.failure === undefined ? "" : html`<div class="banner err">${kindChip(instance.failure.kind)} ${instance.failure.meaning}</div>`}
<section class="panel">${detailFacts(report, basePath, nowEpochMillis)}</section>
<section class="panel">${verdictBanner(report)}</section>
<section class="panel">
<h2>History of run ${instance.runNumber} (${history.length} ${history.length === 1 ? "step" : "steps"})</h2>
${payloadsRevealed ? "" : html`<p class="muted">Payloads are hidden: the dashboard shows request types and outcomes only.</p>`}
<div class="toolbar"><button type="button" data-expand="all" hidden>Expand all</button><button type="button" data-expand="none" hidden>Collapse all</button></div>
${history.length === 0 ? html`<p class="muted">Nothing recorded yet.</p>` : html`<ol class="timeline">${history.map(stepRow)}</ol>`}
</section>`,
    nonce,
  )
}

export const messagePage = (title: string, message: string, basePath: string, nonce: string): string =>
  layout(title, html`<p><a href="${basePath}">All instances</a></p><h1>${title}</h1><p>${message}</p>`, nonce)
