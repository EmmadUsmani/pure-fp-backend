import { execFileSync } from "node:child_process"
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"

const packageDirectory = path.join(import.meta.dirname, "..")
const outDirectory = path.resolve(process.argv[2] ?? path.join(packageDirectory, "dist"))
const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc")

rmSync(outDirectory, { recursive: true, force: true })
execFileSync(process.execPath, [tsc, "-p", "tsconfig.build.json", "--outDir", outDirectory], {
  cwd: packageDirectory,
  stdio: "inherit",
})

// tsc rewrites relative `.ts` specifiers in the emitted JavaScript but leaves them in the declaration files.
const relativeTsSpecifier = /(\bfrom\s*["']\.[^"']*|\bimport\s*\(\s*["']\.[^"']*)\.ts(["'])/g
for (const entry of readdirSync(outDirectory, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !entry.name.endsWith(".d.ts")) continue
  const file = path.join(entry.parentPath, entry.name)
  writeFileSync(file, readFileSync(file, "utf8").replace(relativeTsSpecifier, "$1.js$2"))
}
