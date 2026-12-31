import { describe, expect, it } from "vitest"
import { parseCommand, runCli } from "@pure-fp-backend/framework/cli"
import { checkoutId, parsed, seededContext } from "./cli.fixtures.ts"

describe("parseCommand", () => {
  it.each([
    [["workflow:inspect", "wf-1"], { name: "inspect", id: "wf-1", json: false }],
    [["workflow:inspect", "wf-1", "--json"], { name: "inspect", id: "wf-1", json: true }],
    [["workflow:replay", "wf-1", "--until", "4"], { name: "replay", id: "wf-1", mode: { kind: "until", step: 4 }, json: false }],
    [
      ["workflow:replay", "--what-if", `7={"ok":false,"error":{"tag":"PaymentDeclined"}}`, "wf-1", "--json"],
      { name: "replay", id: "wf-1", mode: { kind: "whatIf", step: 7, result: { ok: false, error: { tag: "PaymentDeclined" } } }, json: true },
    ],
    [["workflow:replay", "wf-1", "--what-if", "2=null"], { name: "replay", id: "wf-1", mode: { kind: "whatIf", step: 2, result: null }, json: false }],
  ])("%j", (argv, command) => {
    expect(parseCommand(argv)).toEqual({ ok: true, value: command })
  })

  it.each([
    [[], "expected a command and exactly one workflow id"],
    [["workflow:inspect"], "expected a command and exactly one workflow id"],
    [["workflow:inspect", "a", "b"], "expected a command and exactly one workflow id"],
    [["workflow:inspect", "a", "--until", "1"], "workflow:inspect takes no --until or --what-if"],
    [["workflow:nope", "a"], `unknown command "workflow:nope"`],
    [["workflow:replay", "a"], "workflow:replay needs exactly one of --until <k> or --what-if <k>=<json>"],
    [["workflow:replay", "a", "--until", "1", "--what-if", "1=1"], "workflow:replay needs exactly one of --until <k> or --what-if <k>=<json>"],
    [["workflow:replay", "a", "--until=-1"], `--until expects a non-negative integer, got "-1"`],
    [["workflow:replay", "a", "--until", "two"], `--until expects a non-negative integer, got "two"`],
    [["workflow:replay", "a", "--what-if", "{}"], `--what-if expects <k>=<json>, got "{}"`],
    [["workflow:replay", "a", "--what-if", "x=1"], `--what-if expects <k>=<json>, got "x=1"`],
    [["workflow:replay", "a", "--what-if", "3={nope"], "--what-if 3=... is not valid JSON"],
  ])("rejects %j", (argv, message) => {
    expect(parseCommand(argv)).toEqual({ ok: false, error: message })
  })

  it("rejects an unknown option", () => {
    const parsedCommand = parseCommand(["workflow:inspect", "a", "--verbose"])
    expect(parsedCommand.ok).toBe(false)
  })
})

describe("run", () => {
  it("dispatches inspect and exits 0", async () => {
    const { context, text } = await seededContext()
    expect(await runCli({ ...context, argv: ["workflow:inspect", checkoutId] })).toBe(0)
    expect(text()).toContain("workflow  checkout (checkout-o-1)")
  })

  it("dispatches replay --what-if with the JSON given on the command line", async () => {
    const { context, text } = await seededContext()
    const answer = `7={"ok":false,"error":{"tag":"PaymentDeclined"}}`
    expect(await runCli({ ...context, argv: ["workflow:replay", checkoutId, "--what-if", answer, "--json"] })).toBe(0)
    expect(parsed(text()).whatIfResult).toEqual({ ok: false, error: { tag: "PaymentDeclined" } })
  })

  it("prints the usage and exits 2 for a bad command line", async () => {
    const { context, text } = await seededContext()
    expect(await runCli({ ...context, argv: ["workflow:replay", checkoutId] })).toBe(2)
    expect(text()).toContain("error: workflow:replay needs exactly one of")
    expect(text()).toContain("usage: node src/app/cli/main.ts <command> [options]")
  })

  it("exits 1 for an unknown id", async () => {
    const { context } = await seededContext()
    expect(await runCli({ ...context, argv: ["workflow:inspect", "nope"] })).toBe(1)
  })
})
