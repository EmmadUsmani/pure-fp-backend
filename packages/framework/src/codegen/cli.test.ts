import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { main, usage } from "./cli.ts"
import { renderEntity } from "./index.ts"
import { demoDirectory, demoEntities, generatedFiles } from "./demo.fixtures.ts"

const directories: string[] = []
afterEach(() => directories.splice(0).forEach((directory) => rmSync(directory, { recursive: true, force: true })))

const run = async (...argv: string[]) => {
  const lines: string[] = []
  const code = await main(argv, (line) => lines.push(line))
  return { code, output: lines.join("\n") }
}

const schema = path.join(demoDirectory, "customer/db.schema.ts")

describe("pfb-generate entity", () => {
  it("loads the table from <module>#<export> and writes what generateEntity writes", async () => {
    const outDir = mkdtempSync(path.join(tmpdir(), "codegen-cli-"))
    directories.push(outDir)

    const { code, output } = await run("entity", "--table", `${schema}#customers`, "--entity", "Customer", "--out", outDir)

    expect(code).toBe(0)
    expect(output.split("\n")).toHaveLength(generatedFiles.length)
    const expected = renderEntity({
      ...demoEntities[0]!,
      tableModule: path.relative(path.join(outDir, "customer"), schema),
      regenerateCommand: `pfb-generate entity --table ${schema}#customers --entity Customer --out ${outDir}`,
    })
    expected.forEach(({ path: file, contents }) => expect(readFileSync(path.join(outDir, file), "utf8"), file).toBe(contents))
  })

  it("rejects a --domain path that is not a .pure.ts module, and writes nothing", async () => {
    const outDir = mkdtempSync(path.join(tmpdir(), "codegen-cli-"))
    directories.push(outDir)

    const { code, output } = await run("entity", "--table", `${schema}#customers`, "--entity", "Customer", "--out", outDir, "--domain", "./app/domain.ts")

    expect(code).toBe(1)
    expect(output).toBe("error: --domain must be a .pure.ts module, because the generated requests.pure.ts imports it; got ./app/domain.ts")
    expect(readdirSync(outDir)).toEqual([])
  })

  it("prints the usage and exits 2 when an argument is missing", async () => {
    expect(await run()).toEqual({ code: 2, output: usage })
    expect(await run("entity", "--entity", "Customer")).toEqual({ code: 2, output: usage })
    expect(await run("entity", "--table", "no-export-name", "--entity", "Customer", "--out", ".")).toEqual({ code: 2, output: usage })
  })

  it("reports a module that does not export the table, and exits 1", async () => {
    const { code, output } = await run("entity", "--table", `${schema}#missing`, "--entity", "Customer", "--out", tmpdir())
    expect(code).toBe(1)
    expect(output).toContain('does not export a Drizzle table named "missing"')
  })

  it("reports an unknown option, and exits 1", async () => {
    expect((await run("entity", "--nope")).code).toBe(1)
  })
})
