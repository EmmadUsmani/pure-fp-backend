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
    message: "Workflows must be deterministic: `new Date()` reads the clock. Take the time from an activity.",
  },
  {
    selector: "CallExpression[callee.name='Date']",
    message: "Workflows must be deterministic: `Date()` reads the clock. Take the time from an activity.",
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
  message: `Workflows must be deterministic: \`${object}.${property}\` is nondeterministic or performs I/O. Use an activity.`,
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
  message: `Workflows must be deterministic: \`${name}\` is nondeterministic or performs I/O. Use an activity.`,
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
      "no-restricted-syntax": ["error", throwBan],
      "functional/immutable-data": "error",
      "functional/no-let": "error",
    },
  },
  {
    files: ["core/assertNever.ts"],
    rules: { "no-restricted-syntax": "off" },
  },
  {
    files: ["core/workflow/replay*.ts"],
    rules: { "functional/no-let": "off" },
  },
  {
    files: ["core/workflows/**/*.ts"],
    rules: {
      "no-restricted-syntax": ["error", ...nondeterministicSyntax],
      "no-restricted-properties": ["error", ...nondeterministicProperties],
      "no-restricted-globals": ["error", ...nondeterministicGlobals],
    },
  },
)
