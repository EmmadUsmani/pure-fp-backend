// Turns the counterexample TLA-ts prints into a regression fixture.
//
//   node scripts/trace-to-fixture.mjs <name> [trace-file] [--out <dir>]
//
// Reads the output of `tla <model> -noGenerateSpecTE` from `trace-file`, or from stdin, takes the `history` variable
// of the last state of the trace and writes it as <dir>/<name>.history.json (default: src/modules/checkout): the
// `{ path, request, result }` entries the runtime would have stored, in order.

import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const fail = (message) => {
  console.error(`trace-to-fixture: ${message}`)
  process.exit(1)
}

const isIdentifierCharacter = (character) => /[A-Za-z0-9_]/.test(character)

/**
 * Parses one TLA-ts value: `<< a, b >>` sequences, `[ k |-> v ]` records, `{ a, b }` sets, strings, integers,
 * TRUE and FALSE. `Undefined` is `undefined`, which a record leaves out and a sequence keeps as null.
 */
const parseValue = (text) => {
  const state = { position: 0 }
  const peek = (length = 1) => text.slice(state.position, state.position + length)
  const skipSpaces = () => {
    while (/\s/.test(peek())) state.position += 1
  }
  const expect = (token) => {
    skipSpaces()
    if (peek(token.length) !== token) fail(`expected "${token}" at offset ${state.position}, found "${peek(12)}"`)
    state.position += token.length
  }
  const identifier = () => {
    const start = state.position
    while (state.position < text.length && isIdentifierCharacter(peek())) state.position += 1
    return text.slice(start, state.position)
  }

  const items = (close) => {
    skipSpaces()
    if (peek(close.length) === close) {
      state.position += close.length
      return []
    }
    const found = [value()]
    skipSpaces()
    while (peek() === ",") {
      state.position += 1
      found.push(value())
      skipSpaces()
    }
    expect(close)
    return found
  }

  const record = () => {
    const fields = {}
    skipSpaces()
    do {
      skipSpaces()
      if (peek() === ",") state.position += 1
      skipSpaces()
      const key = identifier()
      if (key === "") fail(`expected a field name at offset ${state.position}, found "${peek(12)}"`)
      expect("|->")
      const fieldValue = value()
      if (fieldValue !== undefined) fields[key] = fieldValue
      skipSpaces()
    } while (peek() === ",")
    expect("]")
    return fields
  }

  const string = () => {
    const start = state.position
    state.position += 1
    while (peek() !== '"') {
      if (state.position >= text.length) fail(`unterminated string at offset ${start}`)
      state.position += peek() === "\\" ? 2 : 1
    }
    state.position += 1
    return JSON.parse(text.slice(start, state.position))
  }

  const value = () => {
    skipSpaces()
    if (peek(2) === "<<") {
      state.position += 2
      return items(">>").map((item) => (item === undefined ? null : item))
    }
    if (peek() === "[") {
      state.position += 1
      return record()
    }
    if (peek() === "{") {
      state.position += 1
      return items("}")
    }
    if (peek() === '"') return string()
    const number = /^-?\d+/.exec(text.slice(state.position))?.[0]
    if (number !== undefined) {
      state.position += number.length
      return Number(number)
    }
    const word = identifier()
    if (word === "TRUE") return true
    if (word === "FALSE") return false
    if (word === "Undefined") return undefined
    return fail(`unexpected "${word || peek(12)}" at offset ${state.position}`)
  }

  const parsed = value()
  skipSpaces()
  if (state.position < text.length) fail(`unexpected "${peek(12)}" after the value, at offset ${state.position}`)
  return parsed
}

/** The text of the last `State n:` block of a TLA-ts trace. */
const lastState = (trace) => {
  const headers = [...trace.matchAll(/^State \d+:.*$/gm)]
  const last = headers.at(-1)
  if (last === undefined) fail("no `State n:` found: is this the output of a failed model check?")
  return trace.slice(last.index + last[0].length)
}

/** The expression a state assigns to `variable`: from `/\ variable = ` to the next line starting with `/\ `. */
const variableOf = (state, variable) => {
  const start = state.indexOf(`\n/\\ ${variable} = `)
  if (start === -1) fail(`the last state has no variable "${variable}"`)
  const body = state.slice(start + `\n/\\ ${variable} = `.length)
  const end = body.search(/\n(\/\\ |\s*$)/)
  return end === -1 ? body : body.slice(0, end)
}

const toEntry = (entry, index) => {
  const { path, request, result } = entry ?? {}
  if (typeof path !== "string" || typeof request !== "object" || request === null) fail(`history entry ${index} is not a { path, request, result }`)
  return { path, request, result }
}

const parseHistory = (trace) => {
  const history = parseValue(variableOf(lastState(trace), "history"))
  if (!Array.isArray(history)) fail("`history` is not a sequence")
  return history.map(toEntry)
}

const args = process.argv.slice(2)
const outFlag = args.indexOf("--out")
const outDir = outFlag === -1 ? fileURLToPath(new URL("../src/modules/checkout/", import.meta.url)) : args[outFlag + 1]
const positional = outFlag === -1 ? args : args.filter((_argument, index) => index !== outFlag && index !== outFlag + 1)
const [name, traceFile] = positional
if (name === undefined || outDir === undefined) fail("usage: node scripts/trace-to-fixture.mjs <name> [trace-file] [--out <dir>]")

const trace = readFileSync(traceFile ?? 0, "utf8")
const target = join(outDir, `${name}.history.json`)
const history = parseHistory(trace)
writeFileSync(target, `${JSON.stringify(history, null, 2)}\n`)
console.log(`${target}: ${history.length} history entries`)
