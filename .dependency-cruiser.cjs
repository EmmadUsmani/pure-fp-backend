/** @type {import("dependency-cruiser").IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "framework-core-is-pure",
      comment: "The framework's core is plain TypeScript: it may import only other files under its own core/.",
      severity: "error",
      from: { path: "^packages/framework/src/core/", pathNot: "\\.(test|fixtures)\\.ts$" },
      to: { pathNot: "^packages/framework/src/core/" },
    },
    {
      name: "app-core-is-pure",
      comment:
        "The app's core/ is plain TypeScript: it may import only other files under core/ and the framework's pure entry.",
      severity: "error",
      from: { path: "^core/" },
      to: { pathNot: ["^core/", "^packages/framework/src/core/index\\.ts$"] },
    },
    {
      name: "framework-does-not-import-the-app",
      comment: "The framework is a package: it must not reach into the example app that consumes it.",
      severity: "error",
      from: { path: "^packages/framework/" },
      to: { path: "^(core|app|adapters|cli|http|mcp|models|simulators|scripts|test|relay)/" },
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
