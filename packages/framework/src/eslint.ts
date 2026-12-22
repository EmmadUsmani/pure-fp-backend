import type { Linter } from "eslint"
import functional from "eslint-plugin-functional"

export type PurityOptions = {
  /** Files that must be pure and deterministic: the code a workflow is replayed from. */
  readonly coreGlobs: readonly string[]
  /** Files inside `coreGlobs` that may use `let`: replay is a loop over a generator. */
  readonly replayGlobs?: readonly string[]
  /** Files inside `coreGlobs` that may `throw`: unreachable code after an exhaustive switch. */
  readonly throwAllowedGlobs?: readonly string[]
}

const throwBan = {
  selector: "ThrowStatement",
  message: "core/ models errors as values (Result); only assertNever may throw.",
}

const nondeterministicSyntax = [
  throwBan,
  {
    selector: "NewExpression[callee.name='Date'][arguments.length=0]",
    message: "core/ must be deterministic: `new Date()` reads the clock. Yield a `Now` request instead.",
  },
  {
    selector: "CallExpression[callee.name='Date']",
    message: "core/ must be deterministic: `Date()` reads the clock. Yield a `Now` request instead.",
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
  message: `core/ must be deterministic: \`${object}.${property}\` is nondeterministic or performs I/O. Yield a request instead.`,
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
  message: `core/ must be deterministic: \`${name}\` is nondeterministic or performs I/O. Yield a request instead.`,
}))

const forFiles = (globs: readonly string[], config: Omit<Linter.Config, "files">): Linter.Config[] =>
  globs.length === 0 ? [] : [{ files: [...globs], ...config }]

/** The ESLint rules that keep a `core/` tree pure: no clock, no randomness, no I/O globals, no `throw`, no mutation. */
export const purityRules = ({ coreGlobs, replayGlobs = [], throwAllowedGlobs = [] }: PurityOptions): Linter.Config[] => [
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
