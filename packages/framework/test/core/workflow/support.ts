import { ok } from "../../../src/core/result.ts"
import { All, defineRequest, type Request } from "../../../src/core/workflow/index.ts"

export const Step = defineRequest<{ readonly label: string }, never, string>()("Step")

type AllPayload = { readonly requests: readonly Request[] }

/**
 * A pure stand-in interpreter: answers `All` by answering every item (recursively) and everything else with `answer`.
 */
export const answering =
  (answer: (request: Request) => unknown) =>
  (request: Request): unknown =>
    request.type === All.type
      ? ok((request.payload as AllPayload).requests.map(answering(answer)))
      : answer(request)

export const labelOf = (request: Request): string => (request.payload as { readonly label: string }).label
