import { Schema } from "effect"
import type { McpToolInput } from "@pure-fp-backend/framework/mcp"

/**
 * Validates a call's `arguments` against `schema`, gives the workflow only what it takes, and describes
 * the arguments as JSON Schema for the tool listing. The result is a Standard Schema, so the
 * framework never sees which library produced it.
 */
export const toolInput = <S extends Schema.Codec<unknown>, I>(schema: S, select: (decoded: S["Type"]) => I): McpToolInput<I> => {
  const standard = Schema.toStandardJSONSchemaV1(Schema.toStandardSchemaV1(schema))["~standard"]
  return {
    "~standard": {
      version: 1,
      vendor: standard.vendor,
      jsonSchema: standard.jsonSchema,
      validate: async (value) => {
        const result = await standard.validate(value)
        return result.issues === undefined ? { value: select(result.value) } : result
      },
    },
  }
}
