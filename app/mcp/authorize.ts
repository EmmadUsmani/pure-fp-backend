import { createHash, timingSafeEqual } from "node:crypto"
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js"

/** What an authorizer may look at: the tool and whatever the transport knows about the caller. */
export type McpCallContext = {
  readonly tool: string
  readonly sessionId?: string
  readonly requestId: string | number
  /** Set by a transport that authenticated the request (Streamable HTTP behind an auth layer). */
  readonly authInfo?: AuthInfo
  /** The headers of the HTTP request; absent on stdio. */
  readonly headers?: Readonly<Record<string, string | readonly string[] | undefined>>
}

/** Decides whether a call to a tool that writes may run. Called before the input is read. */
export type Authorizer = (context: McpCallContext) => boolean | Promise<boolean>

const digest = (text: string): Buffer => createHash("sha256").update(text).digest()

const bearerToken = ({ authInfo, headers }: McpCallContext): string | undefined => {
  if (authInfo !== undefined) return authInfo.token
  const header = headers?.authorization
  const value = typeof header === "string" ? header : undefined
  return value?.match(/^Bearer (.+)$/i)?.[1]
}

/**
 * Allows a call that carries `expectedToken` as its bearer token (the transport's `authInfo`, or the
 * `Authorization: Bearer` header). With no expected token it allows nothing: writes are opt-in.
 */
export const bearerTokenAuthorizer =
  (expectedToken: string | undefined): Authorizer =>
  (context) => {
    const presented = bearerToken(context)
    if (expectedToken === undefined || expectedToken === "" || presented === undefined) return false
    return timingSafeEqual(digest(presented), digest(expectedToken))
  }
