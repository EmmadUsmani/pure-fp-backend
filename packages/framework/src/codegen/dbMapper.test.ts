import { describe, expect, it } from "vitest"
import type { Customer } from "../../../../examples/codegen-demo/customer/types.pure.ts"
import { customerFromRow, customerToRow, describeCorruptRow, valueOrThrow } from "../../../../examples/codegen-demo/customer/db.mapper.ts"
import { articleFromRow, articleToRow } from "../../../../examples/codegen-demo/article/db.mapper.ts"

const customer: Customer = {
  id: "c-1",
  name: "Ada",
  email: "ada@example.com",
  tier: "gold",
  loyaltyPoints: 12,
  marketingOptIn: true,
  notes: null,
  tags: ["early", "vip"],
  preferences: { theme: "dark" },
  signedUpAt: "2026-01-02T03:04:05.000Z",
}

describe("the generated mapper", () => {
  it("round-trips a domain value through a row", () => {
    expect(customerFromRow(customerToRow(customer, 3))).toEqual({ ok: true, value: customer })
  })

  it("stores timestamps as Dates and puts the version in the row", () => {
    const row = customerToRow(customer, 3)
    expect(row.signedUpAt).toEqual(new Date("2026-01-02T03:04:05.000Z"))
    expect(row.version).toBe(3)
  })

  it("round-trips nullable timestamps and numbers", () => {
    const article = { id: 7, title: "T", rating: null, scores: [1, 2], publishedAt: null }
    expect(articleFromRow(articleToRow(article, 1))).toEqual({ ok: true, value: article })
    const published = { ...article, rating: 4.5, publishedAt: "2026-05-06T00:00:00.000Z" }
    expect(articleFromRow(articleToRow(published, 1))).toEqual({ ok: true, value: published })
  })

  it.each([
    ["a tier outside the enum", { tier: "platinum" }, "tier: expected one of standard, gold"],
    ["a non-integer count", { loyaltyPoints: 1.5 }, "loyaltyPoints: expected an integer, got number"],
    ["a null in a required column", { name: null }, "name: expected a string, got object"],
    ["a bad list item", { tags: ["ok", 3] }, "tags[1]: expected a string, got number"],
    ["an invalid date", { signedUpAt: new Date("nope") }, "signedUpAt: expected a valid date, got object"],
  ])("reports %s as a CorruptRow naming the table, key and column", (_name, change, reason) => {
    const result = customerFromRow({ ...(customerToRow(customer, 1) as object), ...change } as ReturnType<typeof customerToRow>)
    expect(result).toEqual({ ok: false, error: { tag: "CorruptRow", table: "customers", key: "c-1", reason } })
  })

  it("makes valueOrThrow reject with the corrupt row's description", () => {
    const corrupt = customerFromRow({ ...customerToRow(customer, 1), name: 5 as unknown as string })
    expect(() => valueOrThrow(corrupt)).toThrow("corrupt row customers/c-1: name: expected a string, got number")
    expect(describeCorruptRow({ tag: "CorruptRow", table: "customers", key: "k", reason: "r" })).toBe("corrupt row customers/k: r")
  })
})
