import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { renderEntity } from "../../src/codegen/index.ts"
import { demoDirectory, demoEntities } from "./demo.ts"

// `UPDATE_GOLDENS=1 pnpm test codegen` rewrites the committed files in examples/codegen-demo from the generator.
const update = process.env.UPDATE_GOLDENS === "1"

describe("generated demo files", () => {
  it.each(demoEntities)("the $entity files are exactly what the generator writes", ({ entity, ...options }) => {
    const files = renderEntity({ ...options, entity })
    expect(files.map(({ path: file }) => file)).toEqual(
      ["domain", "requests", "mapper", "memoryStore", "pgStore", "inputSchema"].map((name) => `${entity.toLowerCase()}/${name}.ts`),
    )
    files.forEach(({ path: file, contents }) => {
      const golden = path.join(demoDirectory, file)
      if (update) {
        mkdirSync(path.dirname(golden), { recursive: true })
        writeFileSync(golden, contents)
      }
      expect(contents, file).toBe(readFileSync(golden, "utf8"))
    })
  })

  it("typecheck", () => {
    const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc")
    // `execFileSync` throws, with tsc's output attached, when the exit code is not 0.
    expect(() => execFileSync(process.execPath, [tsc, "--noEmit", "-p", demoDirectory], { stdio: "pipe", encoding: "utf8" })).not.toThrow()
  }, 120_000)
})
