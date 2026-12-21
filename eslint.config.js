import eslint from "@eslint/js"
import functional from "eslint-plugin-functional"
import { defineConfig, globalIgnores } from "eslint/config"
import tseslint from "typescript-eslint"

const throwBan = {
  selector: "ThrowStatement",
  message: "core/ models errors as values (Result); only core/assertNever.ts may throw.",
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

export default defineConfig(
  globalIgnores(["node_modules/", "dist/", "coverage/"]),

  eslint.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // A `default` case must not hide a union member that was never handled.
      "@typescript-eslint/switch-exhaustiveness-check": [
        "error",
        {
          allowDefaultCaseForExhaustiveSwitch: true,
          considerDefaultExhaustiveForUnions: false,
          requireDefaultForNonUnion: false,
        },
      ],
    },
  },
  {
    // fast-check's assert returns a Promise only for async properties.
    files: ["test/**/*.ts"],
    rules: {
      "@typescript-eslint/no-floating-promises": [
        "error",
        { allowForKnownSafeCalls: [{ from: "package", package: "fast-check", name: "assert" }] },
      ],
    },
  },
  {
    files: ["**/*.js", "**/*.cjs"],
    extends: [tseslint.configs.disableTypeChecked],
  },
  {
    files: ["**/*.cjs"],
    languageOptions: { globals: { module: "writable" } },
  },

  {
    files: ["core/**/*.ts"],
    plugins: { functional },
    rules: {
      "no-restricted-syntax": ["error", ...nondeterministicSyntax],
      "no-restricted-properties": ["error", ...nondeterministicProperties],
      "no-restricted-globals": ["error", ...nondeterministicGlobals],
      "functional/immutable-data": "error",
      "functional/no-let": "error",
    },
  },
  {
    // The one sanctioned throw: unreachable code after an exhaustive switch.
    files: ["core/assertNever.ts"],
    rules: { "no-restricted-syntax": ["error", ...nondeterministicSyntax.filter((rule) => rule !== throwBan)] },
  },
  {
    files: ["core/workflow/replay*.ts"],
    rules: { "functional/no-let": "off" },
  },
)
