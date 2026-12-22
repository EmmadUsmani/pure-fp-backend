import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const packageDir = fileURLToPath(new URL("..", import.meta.url))
const manifest = JSON.parse(readFileSync(path.join(packageDir, "package.json"), "utf8")) as {
  readonly exports: Readonly<Record<string, string>>
  readonly publishConfig: { readonly exports: Readonly<Record<string, { readonly types: string; readonly default: string }>> }
}

const specifierPattern = /(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g
const effectPattern = /^(?:effect|@effect)(?:\/|$)/

const outDirectory = path.join(mkdtempSync(path.join(tmpdir(), "framework-dts-")), "dist")

/** Every module specifier reachable from `entry` through the emitted declaration files. */
const reachableSpecifiers = (entry: string): readonly string[] => {
  const visited = new Set<string>()
  const specifiers: string[] = []
  const visit = (file: string): void => {
    if (visited.has(file)) return
    visited.add(file)
    for (const [, specifier = ""] of readFileSync(file, "utf8").matchAll(specifierPattern)) {
      specifiers.push(specifier)
      if (specifier.startsWith(".")) visit(path.resolve(path.dirname(file), specifier.replace(/\.js$/, ".d.ts")))
    }
  }
  visit(entry)
  return specifiers
}

describe("the public entry points (principle 9: effect is internal)", () => {
  beforeAll(() => {
    execFileSync(process.execPath, ["scripts/build.mjs", outDirectory], { cwd: packageDir, stdio: "pipe" })
  }, 60_000)

  afterAll(() => rmSync(path.dirname(outDirectory), { recursive: true, force: true }))

  it("publishes the same subpaths it exposes in the workspace", () => {
    expect(Object.keys(manifest.publishConfig.exports)).toEqual(Object.keys(manifest.exports))
  })

  it("emits declaration files whose relative imports name .js files, as the published JavaScript does", () => {
    const entry = path.join(outDirectory, "core", "index.d.ts")
    const relative = reachableSpecifiers(entry).filter((specifier) => specifier.startsWith("."))
    expect(relative.length).toBeGreaterThan(0)
    expect(relative.filter((specifier) => !specifier.endsWith(".js"))).toEqual([])
  })

  it.each(Object.entries(manifest.publishConfig.exports))("%s: its declaration files import no effect", (_subpath, target) => {
    const entry = path.join(outDirectory, path.relative("./dist", target.types))
    const specifiers = reachableSpecifiers(entry)
    expect(specifiers.length).toBeGreaterThan(0)
    expect(specifiers.filter((specifier) => effectPattern.test(specifier))).toEqual([])
  })
})
