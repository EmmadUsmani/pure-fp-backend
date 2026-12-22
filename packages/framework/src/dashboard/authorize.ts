import { createHash, timingSafeEqual } from "node:crypto"

/** What an authorizer may look at: the request and, when the server knows it, the address the connection came from. */
export type DashboardCaller = {
  readonly request: Request
  readonly remoteAddress?: string
}

/** Decides whether a request may use the dashboard. Called before anything is read from the store. */
export type Authorize = (caller: DashboardCaller) => boolean | Promise<boolean>

const loopbackAddresses: ReadonlySet<string> = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"])

const digest = (text: string): Buffer => createHash("sha256").update(text).digest()

const presentedToken = ({ headers }: Request): string | undefined => headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1]

/**
 * Allows a connection from the loopback interface, and any request that carries `token` as its
 * `Authorization: Bearer` header. A caller whose address is unknown (a request handed in without a socket) counts as
 * remote. Behind a reverse proxy on the same machine every request arrives from loopback, so give such a deployment
 * its own `authorize`.
 */
export const localOrBearerToken =
  (token: string | undefined): Authorize =>
  ({ request, remoteAddress }) => {
    if (remoteAddress !== undefined && loopbackAddresses.has(remoteAddress)) return true
    const presented = presentedToken(request)
    return token !== undefined && token !== "" && presented !== undefined && timingSafeEqual(digest(presented), digest(token))
  }
