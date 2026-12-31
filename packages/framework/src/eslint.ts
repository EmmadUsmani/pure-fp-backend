import type { ESLint, Linter, Rule } from "eslint"
import functional from "eslint-plugin-functional"

export type PurityOptions = {
  /** Files that must be pure and deterministic: the code a workflow is replayed from. Default: every `.pure.ts` file. */
  readonly coreGlobs?: readonly string[]
  /** Files inside `coreGlobs` that may use `let`: replay is a loop over a generator. */
  readonly replayGlobs?: readonly string[]
  /** Files inside `coreGlobs` that may `throw`: unreachable code after an exhaustive switch. */
  readonly throwAllowedGlobs?: readonly string[]
}

const throwBan = {
  selector: "ThrowStatement",
  message: "Pure code models errors as values (Result); only assertNever may throw.",
}

const nondeterministicSyntax = [
  throwBan,
  {
    selector: "NewExpression[callee.name='Date'][arguments.length=0]",
    message: "Pure code must be deterministic: `new Date()` reads the clock. Yield a `Now` request instead.",
  },
  {
    selector: "CallExpression[callee.name='Date']",
    message: "Pure code must be deterministic: `Date()` reads the clock. Yield a `Now` request instead.",
  },
]

const nondeterministicProperties = [
  ["Date", "now"],
  ["Math", "random"],
  ["crypto", "randomUUID"],
  ["crypto", "getRandomValues"],
  ["performance", "now"],
  ["globalThis", "crypto"],
  ["globalThis", "performance"],
  ["globalThis", "process"],
  ["globalThis", "fetch"],
  ["globalThis", "setTimeout"],
  ["globalThis", "setInterval"],
].map(([object, property]) => ({
  object,
  property,
  message: `Pure code must be deterministic: \`${object}.${property}\` is nondeterministic or performs I/O. Yield a request instead.`,
}))

const nondeterministicGlobals = [
  "fetch",
  "process",
  "setTimeout",
  "setInterval",
  "setImmediate",
  "crypto",
  "performance",
].map((name) => ({
  name,
  message: `Pure code must be deterministic: \`${name}\` is nondeterministic or performs I/O. Yield a request instead.`,
}))

const forFiles = (globs: readonly string[], config: Omit<Linter.Config, "files">): Linter.Config[] =>
  globs.length === 0 ? [] : [{ files: [...globs], ...config }]

/** The ESLint rules that keep a `.pure.ts` file pure: no clock, no randomness, no I/O globals, no `throw`, no mutation. */
export const purityRules = ({
  coreGlobs = ["**/*.pure.ts"],
  replayGlobs = [],
  throwAllowedGlobs = [],
}: PurityOptions = {}): Linter.Config[] => [
  ...forFiles(coreGlobs, {
    plugins: { functional },
    rules: {
      "no-restricted-syntax": ["error", ...nondeterministicSyntax],
      "no-restricted-properties": ["error", ...nondeterministicProperties],
      "no-restricted-globals": ["error", ...nondeterministicGlobals],
      "functional/immutable-data": "error",
      "functional/no-let": "error",
    },
  }),
  ...forFiles(throwAllowedGlobs, {
    rules: { "no-restricted-syntax": ["error", ...nondeterministicSyntax.filter((rule) => rule !== throwBan)] },
  }),
  ...forFiles(replayGlobs, { rules: { "functional/no-let": "off" } }),
]

const definers: ReadonlySet<string> = new Set(["defineWorkflow", "defineRequest"])

/** Tests and their helpers define throwaway workflows inline, and are never replayed from history. */
const exemptFromDefineInPureFiles = /\.(pure|test|fixtures)\.ts$/

/** The name a call is made by: `f()` or `object.f()`. The second call of `defineRequest<...>()("type")` has none. */
const calleeName = (callee: Rule.Node): string | undefined => {
  if (callee.type === "Identifier") return callee.name
  if (callee.type !== "MemberExpression") return undefined
  const { property, computed } = callee
  if (property.type === "Identifier") return computed ? undefined : property.name
  return property.type === "Literal" && typeof property.value === "string" ? property.value : undefined
}

export const defineInPureFilesRule: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: { description: "Allow `defineWorkflow` and `defineRequest` only in `.pure.ts` files." },
    schema: [],
    messages: {
      impureFile: "{{name}} may only be called in a .pure.ts file, so the purity rules apply to it.",
    },
  },
  create: (context) =>
    exemptFromDefineInPureFiles.test(context.filename)
      ? {}
      : ((aliases: Map<string, string>) => ({
          // `import { defineWorkflow as workflow }`: imports come first, so the alias is known before its calls.
          ImportSpecifier: (node) => {
            const imported = node.imported.type === "Identifier" ? node.imported.name : String(node.imported.value)
            if (definers.has(imported)) aliases.set(node.local.name, imported)
          },
          CallExpression: (node) => {
            const called = calleeName(node.callee as Rule.Node)
            const name = called === undefined ? undefined : (aliases.get(called) ?? (definers.has(called) ? called : undefined))
            if (name === undefined) return
            context.report({ node, messageId: "impureFile", data: { name } })
          },
        }))(new Map()),
}

export const plugin: ESLint.Plugin = { rules: { "define-in-pure-files": defineInPureFilesRule } }

export type DefineInPureFilesOptions = {
  /** Files to check. Every file among them that does not end in `.pure.ts` may not define workflows or requests. */
  readonly files: readonly string[]
  /** Further files to skip. `*.test.ts` and `*.fixtures.ts` are always exempt. */
  readonly ignores?: readonly string[]
}

/**
 * Turns on `pure-fp-backend/define-in-pure-files`, so that a forgotten `.pure.ts` suffix cannot let a workflow skip
 * the purity rules. It matches the names `defineWorkflow` and `defineRequest`, and local names they are imported as.
 */
export const defineInPureFiles = ({ files, ignores = [] }: DefineInPureFilesOptions): Linter.Config[] =>
  forFiles(files, {
    ignores: [...ignores],
    plugins: { "pure-fp-backend": plugin },
    rules: { "pure-fp-backend/define-in-pure-files": "error" },
  })
