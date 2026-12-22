import type { Result } from "@pure-fp-backend/framework"
import { jsonReply, type McpReply } from "@pure-fp-backend/framework/mcp"

/** The value as the call's answer, or the error's tag as an `isError` answer the model can act on. */
export const respond = (result: Result<{ readonly tag: string }, unknown>): McpReply =>
  result.ok ? jsonReply(result.value) : jsonReply({ error: result.error.tag }, { isError: true })
