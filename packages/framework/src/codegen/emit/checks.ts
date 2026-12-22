import type { ColumnKind, ColumnModel } from "../columns.ts"

/** A helper the generated file declares for itself, and the helpers it builds on. */
export type Helper = { readonly source: string; readonly needs?: readonly string[] }
export type HelperRegistry = Readonly<Record<string, Helper>>

/** The checks both the mapper and the input schema use: a value of unknown type in, `Result<reason, value>` out. */
export const commonHelpers: HelperRegistry = {
  Check: { source: "type Check<A> = Result<string, A>" },
  Checker: { source: "type Checker<A> = (value: unknown, field: string) => Check<A>", needs: ["Check"] },
  asText: {
    source: `const asText: Checker<string> = (value, field) =>
  typeof value === "string" ? ok(value) : err(\`\${field}: expected a string, got \${typeof value}\`)`,
    needs: ["Checker"],
  },
  asInteger: {
    source: `const asInteger: Checker<number> = (value, field) =>
  typeof value === "number" && Number.isInteger(value) ? ok(value) : err(\`\${field}: expected an integer, got \${typeof value}\`)`,
    needs: ["Checker"],
  },
  asNumber: {
    source: `const asNumber: Checker<number> = (value, field) =>
  typeof value === "number" && Number.isFinite(value) ? ok(value) : err(\`\${field}: expected a number, got \${typeof value}\`)`,
    needs: ["Checker"],
  },
  asBoolean: {
    source: `const asBoolean: Checker<boolean> = (value, field) =>
  typeof value === "boolean" ? ok(value) : err(\`\${field}: expected a boolean, got \${typeof value}\`)`,
    needs: ["Checker"],
  },
  asOneOf: {
    source: `const asOneOf =
  <const K extends string>(allowed: readonly K[]): Checker<K> =>
  (value, field) => {
    const match = allowed.find((candidate) => candidate === value)
    return match === undefined ? err(\`\${field}: expected one of \${allowed.join(", ")}\`) : ok(match)
  }`,
    needs: ["Checker"],
  },
  asNullable: {
    source: `const asNullable =
  <A>(check: Checker<A>): Checker<A | null> =>
  (value, field) =>
    value === null ? ok(null) : check(value, field)`,
    needs: ["Checker"],
  },
  all: {
    source: `/** The first failure, or every value in order. */
const all = <A>(checks: readonly Check<A>[]): Check<readonly A[]> =>
  checks.reduce<Check<readonly A[]>>(
    (collected, check) => (collected.ok ? (check.ok ? ok([...collected.value, check.value]) : check) : collected),
    ok([]),
  )`,
    needs: ["Check"],
  },
  asListOf: {
    source: `const asListOf =
  <A>(check: Checker<A>): Checker<readonly A[]> =>
  (value, field) =>
    Array.isArray(value)
      ? all(value.map((item: unknown, index) => check(item, \`\${field}[\${index}]\`)))
      : err(\`\${field}: expected an array, got \${typeof value}\`)`,
    needs: ["Checker", "all"],
  },
}

/** The checker expression for a column kind, or `undefined` for a kind with nothing to check (the TODO columns). */
export const checkerOf = ({ kind, nullable }: Pick<ColumnModel, "kind" | "nullable">): { readonly expression: string; readonly helpers: readonly string[] } | undefined => {
  const base = kindChecker(kind)
  if (base === undefined) return undefined
  return nullable
    ? { expression: `asNullable(${base.expression})`, helpers: [...base.helpers, "asNullable"] }
    : base
}

const kindChecker = (kind: ColumnKind): { readonly expression: string; readonly helpers: readonly string[] } | undefined => {
  switch (kind.tag) {
    case "text":
      return { expression: "asText", helpers: ["asText"] }
    case "enum":
      return { expression: `asOneOf([${kind.values.map((value) => JSON.stringify(value)).join(", ")}])`, helpers: ["asOneOf"] }
    case "integer":
      return { expression: "asInteger", helpers: ["asInteger"] }
    case "number":
      return { expression: "asNumber", helpers: ["asNumber"] }
    case "boolean":
      return { expression: "asBoolean", helpers: ["asBoolean"] }
    case "timestamp":
      return { expression: "asTimestamp", helpers: ["asTimestamp"] }
    case "list": {
      const item = kindChecker(kind.item)
      return item === undefined ? undefined : { expression: `asListOf(${item.expression})`, helpers: [...item.helpers, "asListOf"] }
    }
    case "json":
    case "opaque":
      return undefined
  }
}

/** The declarations of `wanted` and everything they build on, each once, in the registry's order. */
export const renderHelpers = (registry: HelperRegistry, wanted: readonly string[]): string => {
  const closure = (names: readonly string[]): readonly string[] =>
    names.flatMap((name) => [name, ...closure(registry[name]?.needs ?? [])])
  const needed = new Set(closure(wanted))
  return Object.entries(registry)
    .filter(([name]) => needed.has(name))
    .map(([, { source }]) => source)
    .join("\n\n")
}
