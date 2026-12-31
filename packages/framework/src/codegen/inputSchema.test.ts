import { describe, expect, it } from "vitest"
import { CreateArticleInputSchema } from "../../../../examples/codegen-demo/article/inputSchema.ts"
import { CreateCustomerInputSchema } from "../../../../examples/codegen-demo/customer/inputSchema.ts"

const valid = { id: "c-1", name: "Ada", email: "ada@example.com", tags: ["vip"], signedUpAt: "2026-01-02T03:04:05Z" }
const validate = (schema: { "~standard": { validate: (value: unknown) => unknown } }, value: unknown) => schema["~standard"].validate(value)

describe("the generated create-input schema", () => {
  it("is a Standard Schema", () => {
    expect(CreateCustomerInputSchema["~standard"]).toMatchObject({ version: 1, vendor: "pfb-codegen" })
  })

  it("accepts the required fields and leaves out the optional ones that were not sent", async () => {
    expect(await validate(CreateCustomerInputSchema, valid)).toEqual({ value: valid })
  })

  it("passes optional fields through, including an explicit null", async () => {
    const full = { ...valid, tier: "gold", loyaltyPoints: 3, marketingOptIn: true, notes: null, preferences: { a: 1 } }
    expect(await validate(CreateCustomerInputSchema, full)).toEqual({ value: full })
  })

  it("drops fields that are not columns", async () => {
    expect(await validate(CreateCustomerInputSchema, { ...valid, version: 9, extra: true })).toEqual({ value: valid })
  })

  it("reports every problem with the field it belongs to", async () => {
    const result = await validate(CreateCustomerInputSchema, { name: 5, email: "e", tags: "x", tier: "platinum", signedUpAt: "yesterday" })
    expect(result).toEqual({
      issues: [
        { message: "id: is required", path: ["id"] },
        { message: "name: expected a string, got number", path: ["name"] },
        { message: "tier: expected one of standard, gold", path: ["tier"] },
        { message: "tags: expected an array, got string", path: ["tags"] },
        { message: "signedUpAt: expected an ISO 8601 timestamp", path: ["signedUpAt"] },
      ],
    })
  })

  it("rejects what is not an object", async () => {
    for (const input of [null, "x", 3, [], undefined]) {
      expect(await validate(CreateCustomerInputSchema, input)).toEqual({ issues: [{ message: "expected an object" }] })
    }
  })

  it("takes no id for a table whose key the database assigns", async () => {
    expect(await validate(CreateArticleInputSchema, { id: 4, title: "T", scores: [1, 2] })).toEqual({ value: { title: "T", scores: [1, 2] } })
    expect(await validate(CreateArticleInputSchema, { title: "T", scores: [1, "2"] })).toEqual({
      issues: [{ message: "scores[1]: expected an integer, got string", path: ["scores"] }],
    })
  })
})
