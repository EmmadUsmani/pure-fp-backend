import type { InstanceQuery, InstanceStatus } from "../runtime/index.ts"

export const statuses: readonly InstanceStatus[] = ["running", "waiting", "completed", "failed"]

export const defaultLimit = 25
export const maxLimit = 200

/** What a listing is filtered by; the same names are the query parameters of the page and of the JSON. */
export type ListFilters = {
  readonly status?: InstanceStatus
  readonly name?: string
  readonly idPrefix?: string
  readonly limit: number
}

const nonEmpty = (value: string | null): string | undefined => (value === null || value === "" ? undefined : value)

const limitOf = (value: string | null): number => {
  const limit = Number(value)
  return Number.isInteger(limit) && limit >= 1 ? Math.min(limit, maxLimit) : defaultLimit
}

/** Unknown statuses and unreadable limits fall back to no filter and the default limit: a page should not fail on a stale link. */
export const parseFilters = (params: URLSearchParams): ListFilters => {
  const status = statuses.find((candidate) => candidate === params.get("status"))
  const name = nonEmpty(params.get("name"))
  const idPrefix = nonEmpty(params.get("idPrefix"))
  return {
    ...(status === undefined ? {} : { status }),
    ...(name === undefined ? {} : { name }),
    ...(idPrefix === undefined ? {} : { idPrefix }),
    limit: limitOf(params.get("limit")),
  }
}

export const instanceQuery = (filters: ListFilters, params: URLSearchParams): InstanceQuery => {
  const cursor = nonEmpty(params.get("cursor"))
  return { ...filters, ...(cursor === undefined ? {} : { cursor }) }
}

/** `filters` with any of them allowed to be unset on purpose. */
export type FilterChoice = { readonly [Key in keyof ListFilters]: ListFilters[Key] | undefined } & { readonly limit: number }

/** The query string that reproduces `filters` (and a page `cursor`); the default limit is left out. */
export const queryString = ({ status, name, idPrefix, limit }: FilterChoice, cursor?: string): string => {
  const params = new URLSearchParams()
  if (status !== undefined) params.set("status", status)
  if (name !== undefined) params.set("name", name)
  if (idPrefix !== undefined) params.set("idPrefix", idPrefix)
  if (limit !== defaultLimit) params.set("limit", String(limit))
  if (cursor !== undefined) params.set("cursor", cursor)
  const text = params.toString()
  return text === "" ? "" : `?${text}`
}
