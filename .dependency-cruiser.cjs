/** @type {import("dependency-cruiser").IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "pure-files-import-only-pure-files",
      comment: "A .pure.ts file may import only .pure.ts files, the framework's pure entry among them.",
      severity: "error",
      from: { path: "\\.pure\\.ts$" },
      to: { pathNot: "\\.pure\\.ts$" },
    },
    {
      name: "framework-does-not-import-the-app",
      comment: "The framework is a package: it must not reach into the example app that consumes it.",
      severity: "error",
      from: { path: "^packages/framework/" },
      to: { path: "^(src|simulators|scripts|models)/" },
    },
    {
      name: "modules-import-each-other-through-index",
      comment:
        "A module's other files are private: import its index.ts or index.pure.ts. Test helpers are the exception. Models are not held to it: the model checker can load only what it imports directly, not an index that drags in the adapters.",
      severity: "error",
      from: { path: "^src/modules/([^/]+)/", pathNot: "\\.tla\\.ts$" },
      to: {
        path: "^src/modules/",
        pathNot: ["^src/modules/$1/", "^src/modules/[^/]+/index(\\.pure)?\\.ts$", "\\.fixtures\\.ts$"],
      },
    },
    {
      name: "nothing-depends-on-checkout",
      comment: "checkout is the process module that drives the others; the module graph runs one way.",
      severity: "error",
      from: { path: "^src/modules/(?!checkout/)" },
      to: { path: "^src/modules/checkout/", pathNot: "\\.fixtures\\.ts$" },
    },
    {
      name: "shared-and-modules-do-not-import-the-app",
      comment: "src/app/ is the composition root: it imports the modules, never the other way round.",
      severity: "error",
      from: { path: "^src/(shared|modules)/" },
      to: { path: "^src/app/", pathNot: "\\.fixtures\\.ts$" },
    },
    {
      name: "shared-does-not-import-modules",
      comment: "src/shared/ is what modules are built from.",
      severity: "error",
      from: { path: "^src/shared/" },
      to: { path: "^src/modules/" },
    },
    {
      name: "production-does-not-import-fixtures",
      comment: "Test helpers are exempt from the module boundaries, so only tests, helpers and models may import them.",
      severity: "error",
      from: { pathNot: "\\.(test|fixtures|tla)\\.ts$" },
      to: { path: "\\.fixtures\\.ts$" },
    },
    {
      name: "no-circular",
      severity: "error",
      from: {},
      to: { circular: true },
    },
  ],
  options: {
    tsConfig: { fileName: "tsconfig.json" },
    tsPreCompilationDeps: true,
    doNotFollow: { path: "node_modules" },
    exclude: { path: "(^|/)dist/" },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default", "types"],
      extensions: [".ts", ".js", ".json"],
    },
  },
}
