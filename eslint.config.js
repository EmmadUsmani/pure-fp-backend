import eslint from "@eslint/js"
import { defineConfig, globalIgnores } from "eslint/config"
import tseslint from "typescript-eslint"
import { defineInPureFiles, purityRules } from "@pure-fp-backend/framework/eslint"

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
    // `core/` is the example app's pure code until its files take the suffix.
    coreGlobs: ["**/*.pure.ts", "core/**/*.ts"],
    replayGlobs: ["packages/*/src/core/workflow/replay*.pure.ts"],
    throwAllowedGlobs: ["packages/*/src/core/assertNever.pure.ts"],
  }),
  // The app joins once its workflows live in `.pure.ts` files.
  ...defineInPureFiles({ files: ["packages/**/*.ts"] }),
)
