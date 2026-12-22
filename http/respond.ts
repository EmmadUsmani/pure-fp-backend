import type { Result } from "@pure-fp-backend/framework"
import type { Reply } from "@pure-fp-backend/framework/http"

const statusByErrorTag: Readonly<Record<string, number>> = {
  OrderNotFound: 404,
  WorkflowNotFound: 404,
  InvalidTransition: 409,
  TooMuchContention: 409,
  Unavailable: 503,
}

/** Any other error is a domain rule saying no: the request was understood but cannot be done. */
const unprocessable = 422

/** Answers `successStatus` with the value, or the status of the error's tag with `{ error: tag }`. */
export const respondWith =
  (successStatus: number) =>
  (result: Result<{ readonly tag: string }, unknown>): Reply =>
    result.ok
      ? { status: successStatus, body: result.value }
      : { status: statusByErrorTag[result.error.tag] ?? unprocessable, body: { error: result.error.tag } }
