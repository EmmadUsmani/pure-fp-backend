import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const packageDir = fileURLToPath(new URL("..", import.meta.url))
const manifest = JSON.parse(readFileSync(path.join(packageDir, "package.json"), "utf8")) as {
  readonly exports: Readonly<Record<string, string>>
  readonly dependencies?: Readonly<Record<string, string>>
  readonly peerDependencies?: Readonly<Record<string, string>>
  readonly publishConfig: { readonly exports: Readonly<Record<string, { readonly types: string; readonly default: string }>> }
}

const specifierPattern = /(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g
const effectPattern = /^(?:effect|@effect)(?:\/|$)/

const outDirectory = path.join(mkdtempSync(path.join(tmpdir(), "framework-dts-")), "dist")

type Import = { readonly file: string; readonly specifier: string }

/** Every import reachable from `entry` through the emitted declaration files; `file` is relative to the output directory. */
const reachableImports = (entry: string): readonly Import[] => {
  const visited = new Set<string>()
  const imports: Import[] = []
  const visit = (file: string): void => {
    if (visited.has(file)) return
    visited.add(file)
    for (const [, specifier = ""] of readFileSync(file, "utf8").matchAll(specifierPattern)) {
      imports.push({ file: path.relative(outDirectory, file), specifier })
      if (specifier.startsWith(".")) visit(path.resolve(path.dirname(file), specifier.replace(/\.js$/, ".d.ts")))
    }
  }
  visit(entry)
  return imports
}

/** The one deliberate exception: a socket route is served by an Effect `Socket`, so its type names Effect's. */
const effectAllowedIn = new Set(["http/websocket.d.ts"])

const packageNameOf = (specifier: string): string => specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/")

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
    const relative = reachableImports(entry).filter(({ specifier }) => specifier.startsWith("."))
    expect(relative.length).toBeGreaterThan(0)
    expect(relative.filter(({ specifier }) => !specifier.endsWith(".js"))).toEqual([])
  })

  describe.each(Object.entries(manifest.publishConfig.exports))("%s", (_subpath, target) => {
    const imports = () => reachableImports(path.join(outDirectory, path.relative("./dist", target.types)))

    it("has declaration files that import no effect", () => {
      expect(imports().length).toBeGreaterThan(0)
      expect(imports().filter(({ file, specifier }) => effectPattern.test(specifier) && !effectAllowedIn.has(file))).toEqual([])
    })

    it("imports only packages the manifest depends on or lists as peers", () => {
      const declared = new Set([...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.peerDependencies ?? {})])
      const undeclared = imports()
        .filter(({ specifier }) => !specifier.startsWith(".") && !specifier.startsWith("node:"))
        .map(({ specifier }) => packageNameOf(specifier))
        .filter((name) => !declared.has(name))
      expect([...new Set(undeclared)]).toEqual([])
    })
  })
})
