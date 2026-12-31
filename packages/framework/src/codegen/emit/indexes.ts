import { generatedTypesModule, type Emitter } from "./context.ts"

/** The module's pure public surface. The types are listed only when they live in the module's own folder. */
export const emitPureIndex: Emitter = ({ header, domainModule }) => `${header}

${domainModule === generatedTypesModule ? `export * from "${generatedTypesModule}"\n` : ""}export * from "./requests.pure.ts"
`

/** The module's full public surface: what other code imports. */
export const emitIndex: Emitter = ({ header, names }) => `${header}

export * from "./index.pure.ts"
export * from "./db.mapper.ts"
export * from "./db.ts"
export * from "./memory.ts"
export { ${names.camel}Module } from "./module.ts"
export * from "./schemas.ts"
`
