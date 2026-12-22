import type { Workflow } from "@pure-fp-backend/framework"
import type { StandardSchemaV1Props } from "@pure-fp-backend/framework/http"
import { runEphemeral, type RuntimeOptions } from "@pure-fp-backend/framework/runtime"

/** A JSON Schema document, as the plain object it serializes to. */
export type JsonSchema = Readonly<Record<string, unknown>>

/** What `reply.content` carries: text the model reads. */
export type McpContent = { readonly type: "text"; readonly text: string }

/** What a tool call answers with; `isError` tells the model the call did not do what it asked. */
export type McpReply = {
  readonly content: readonly McpContent[]
  /** A JSON object a client can read without parsing `content`. */
  readonly structuredContent?: Readonly<Record<string, unknown>>
  readonly isError?: boolean
}

/** What the runtime needs to run a tool's workflow. */
export type McpRuntimeConfig = Omit<RuntimeOptions, "workflowId">

/**
 * The Standard JSON Schema extension (https://github.com/standard-schema/standard-schema): a schema that
 * can describe itself. Effect Schema offers it through `Schema.toStandardJSONSchemaV1`.
 */
export type JsonSchemaConverter = {
  readonly input: (options: { readonly target: string }) => JsonSchema
}

export type McpToolInput<I> = {
  readonly "~standard": StandardSchemaV1Props<unknown, I> & { readonly jsonSchema?: JsonSchemaConverter }
}

export type ToolDefinition<I, O> = {
  /** Unique within a server; also the namespace of the workflow ids its calls run under. */
  readonly name: string
  /** What the model reads to decide when to call the tool. */
  readonly description: string
  /** Validates the call's `arguments` and produces the workflow's input. */
  readonly input: McpToolInput<I>
  /**
   * The input as JSON Schema for the tool listing. Optional when `input` can describe itself
   * (Standard JSON Schema); wins over it when both exist.
   */
  readonly inputJsonSchema?: JsonSchema
  readonly workflow: Workflow<I, O>
  readonly respond: (output: O) => McpReply
  /** True when the workflow changes state: the call needs authorization and accepts an `idempotencyKey`. */
  readonly writes: boolean
}

/** One entry of the binding table: a tool bound to the ephemeral workflow that serves it. */
export type Tool = {
  readonly name: string
  readonly description: string
  readonly writes: boolean
  /** The `inputSchema` of the tool listing. A write tool's also offers `idempotencyKey`. */
  readonly inputSchema: JsonSchema
  /** Validates the arguments, runs the workflow as `workflowId` and answers with its reply. */
  readonly handle: (args: unknown, workflowId: string, runtime: McpRuntimeConfig) => Promise<McpReply>
}

export const idempotencyKeyArgument = "idempotencyKey"
export const maxIdempotencyKeyLength = 200

const jsonTarget = "draft-2020-12"

const idempotencyKeyProperty: JsonSchema = {
  type: "string",
  minLength: 1,
  maxLength: maxIdempotencyKeyLength,
  description:
    "Optional. Send the same value when retrying this call and the operation happens once; the retry returns the first call's result.",
}

const describeInput = <I, O>({ name, input, inputJsonSchema }: ToolDefinition<I, O>): JsonSchema => {
  const described = inputJsonSchema ?? input["~standard"].jsonSchema?.input({ target: jsonTarget })
  if (described === undefined) {
    throw new Error(`tool "${name}": give inputJsonSchema, or an input schema that can describe itself as JSON Schema`)
  }
  if (described.type !== "object") throw new Error(`tool "${name}": an MCP tool input must be a JSON Schema of type "object"`)
  return described
}

const withIdempotencyKey = (schema: JsonSchema): JsonSchema => ({
  ...schema,
  properties: { ...(schema.properties as Record<string, unknown> | undefined), [idempotencyKeyArgument]: idempotencyKeyProperty },
})

export const jsonReply = (value: unknown, { isError = false }: { readonly isError?: boolean } = {}): McpReply => {
  const isRecord = typeof value === "object" && value !== null && !Array.isArray(value)
  return {
    content: [{ type: "text", text: JSON.stringify(value) }],
    ...(isRecord ? { structuredContent: value as Readonly<Record<string, unknown>> } : {}),
    ...(isError ? { isError } : {}),
  }
}

export const tool = <I, O>(definition: ToolDefinition<I, O>): Tool => {
  const described = describeInput(definition)
  return {
    name: definition.name,
    description: definition.description,
    writes: definition.writes,
    inputSchema: definition.writes ? withIdempotencyKey(described) : described,
    handle: async (args, workflowId, runtime) => {
      const validated = await definition.input["~standard"].validate(args)
      if (validated.issues !== undefined) return jsonReply({ error: "InvalidInput", issues: validated.issues }, { isError: true })
      const result = await runEphemeral(definition.workflow, validated.value, { ...runtime, workflowId })
      if (!result.ok) {
        console.error(`workflow ${definition.workflow.name} crashed`, {
          workflowId,
          error: result.error.message,
          history: result.history,
        })
        return jsonReply({ error: "Internal", workflowId }, { isError: true })
      }
      return definition.respond(result.output)
    },
  }
}
