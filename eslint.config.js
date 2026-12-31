import eslint from "@eslint/js"
import { defineConfig, globalIgnores } from "eslint/config"
import tseslint from "typescript-eslint"
import { purityRules } from "@pure-fp-backend/framework/eslint"

export default defineConfig(
  globalIgnores(["node_modules/", "**/dist/", "**/coverage/"]),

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
      // Handlers are async by contract (`Promise<Result>`); in-memory ones legitimately never await.
      "@typescript-eslint/require-await": "off",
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
    files: ["**/*.js", "**/*.cjs", "**/*.mjs"],
    extends: [tseslint.configs.disableTypeChecked],
  },
  {
    files: ["**/*.cjs"],
    languageOptions: { globals: { module: "writable" } },
  },
  {
    // Standalone Node scripts (scripts/*.mjs), outside the TypeScript project.
    files: ["**/*.mjs"],
    languageOptions: {
      globals: { URL: "readonly", console: "readonly", fetch: "readonly", process: "readonly", setTimeout: "readonly" },
    },
  },

  ...purityRules({
    coreGlobs: ["core/**/*.ts", "packages/*/src/core/**/*.ts"],
    replayGlobs: ["packages/*/src/core/workflow/replay*.ts"],
    throwAllowedGlobs: ["packages/*/src/core/assertNever.ts"],
  }),
  {
    // Tests sit next to the code they test; they and their helpers are not part of the pure core.
    files: ["packages/*/src/core/**/*.test.ts", "packages/*/src/core/**/*.fixtures.ts"],
    rules: {
      "no-restricted-syntax": "off",
      "no-restricted-properties": "off",
      "no-restricted-globals": "off",
      "functional/immutable-data": "off",
      "functional/no-let": "off",
    },
  },
)
