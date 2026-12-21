import { describe, expect, it } from "vitest"
import {
  commitStock,
  handleStockCommand,
  releaseStock,
  reserveStock,
  type Command,
  type ReservedHold,
  type StockHold,
} from "../../../core/inventory/index.ts"
import { err, ok, type Result } from "../../../core/result.ts"
import { defineWorkflow, drive, saga, type Request } from "../../../core/workflow/index.ts"
import { makeWorld, type Blip, type WorldOptions } from "../checkout/world.ts"
import { holdId, line, o1, orderId, quantity, sku } from "../orders/fixtures.ts"

const skuA = sku("sku-a")
const stocked = (onHand: number): WorldOptions => ({ stock: [{ sku: skuA, onHand }] })
const lineA = line("sku-a", 2, 500)

const handle = (command: Command, respond: (request: Request) => unknown) =>
  drive(defineWorkflow({ name: "t.handle" }, () => handleStockCommand(skuA, command)), undefined, respond).output

/** Runs `body` inside a saga that then fails (or succeeds), so registered undos run (or are discarded). */
const sagaOf = <A>(world: ReturnType<typeof makeWorld>, body: () => Generator<Request, A, unknown>, outcome: "fail" | "succeed") =>
  drive(
    defineWorkflow({ name: "t.saga" }, () =>
      saga(
        (function* (): Generator<Request, Result<string, A>, unknown> {
          const value = yield* body()
          return outcome === "fail" ? err("boom") : ok(value)
        })(),
      ),
    ),
    undefined,
    world.respond,
  )

describe("handleStockCommand", () => {
  it("loads, decides and saves with the loaded version", () => {
    const world = makeWorld(stocked(3))
    const output = handle({ type: "Restock", quantity: quantity(2) }, world.respond)
    expect(output).toMatchObject({ ok: true, value: { onHand: 5 } })
    expect(world.stockItem("sku-a")?.onHand).toBe(5)
    expect(world.types()).toEqual(["inventory/Load", "inventory/Save"])
  })

  it("returns a domain error without saving", () => {
    const world = makeWorld(stocked(1))
    const output = handle({ type: "Reserve", holdId: holdId("a"), orderId: o1, quantity: quantity(2) }, world.respond)
    expect(output).toMatchObject({ ok: false, error: { tag: "InsufficientStock", available: 1 } })
    expect(world.types()).toEqual(["inventory/Load"])
  })

  it("saves nothing for a command already in effect", () => {
    const world = makeWorld(stocked(3))
    const command: Command = { type: "Release", holdId: holdId("never-taken") }
    expect(handle(command, world.respond)).toMatchObject({ ok: true })
    expect(world.types()).toEqual(["inventory/Load"])
  })

  const conflicting = (conflicts: number) => {
    const world = makeWorld(stocked(3))
    const saves = { count: 0 }
    const respond = (request: Request): unknown => {
      if (request.type !== "inventory/Save") return world.respond(request)
      saves.count += 1
      return saves.count <= conflicts
        ? err({ tag: "VersionConflict", expected: 1, actual: 2 })
        : world.respond(request)
    }
    return { world, respond }
  }

  it("reloads and decides again after a lost race", () => {
    const { world, respond } = conflicting(2)
    expect(handle({ type: "Restock", quantity: quantity(1) }, respond)).toMatchObject({ ok: true, value: { onHand: 4 } })
    expect(world.types().filter((type) => type === "inventory/Load")).toHaveLength(3)
  })

  it("gives up as TooMuchContention after three lost races", () => {
    const { world, respond } = conflicting(3)
    expect(handle({ type: "Restock", quantity: quantity(1) }, respond)).toEqual({ ok: false, error: { tag: "TooMuchContention" } })
    expect(world.stockItem("sku-a")?.onHand).toBe(3)
  })

  it("returns Unavailable as an error", () => {
    const world = makeWorld({ ...stocked(3), blips: new Map<number, Blip>([[1, "notApplied"]]) })
    expect(handle({ type: "Restock", quantity: quantity(1) }, world.respond)).toMatchObject({
      ok: false,
      error: { tag: "Unavailable", requestType: "inventory/Save" },
    })
  })
})

describe("reserveStock", () => {
  it("takes a hold under the deterministic id order:sku and returns it as a ReservedHold", () => {
    const world = makeWorld(stocked(5))
    const { output } = sagaOf(world, () => reserveStock(o1, lineA), "succeed")
    expect(output).toEqual(ok(ok({ holdId: "o-1:sku-a", orderId: o1, quantity: 2, sku: "sku-a" })))
    expect(world.activeHolds()).toEqual([{ holdId: "o-1:sku-a", orderId: o1, quantity: 2 }])
  })

  it("is idempotent: reserving again changes nothing", () => {
    const world = makeWorld(stocked(5))
    sagaOf(world, function* () {
      yield* reserveStock(o1, lineA)
      return yield* reserveStock(o1, lineA)
    }, "succeed")
    expect(world.activeHolds()).toHaveLength(1)
  })

  it("registers the release with the saga: a later failure frees the stock", () => {
    const world = makeWorld(stocked(5))
    sagaOf(world, () => reserveStock(o1, lineA), "fail")
    expect(world.activeHolds()).toEqual([])
    expect(world.stockItem("sku-a")?.settled).toEqual([{ holdId: "o-1:sku-a", outcome: "released" }])
  })

  it("keeps the hold when the saga succeeds", () => {
    const world = makeWorld(stocked(5))
    sagaOf(world, () => reserveStock(o1, lineA), "succeed")
    expect(world.activeHolds()).toHaveLength(1)
  })

  it("registers nothing when the stock is insufficient", () => {
    const world = makeWorld(stocked(1))
    const { output } = sagaOf(world, () => reserveStock(o1, lineA), "fail")
    expect(output).toEqual(err("boom"))
    expect(world.types()).toEqual(["inventory/Load"])
  })

  describe("when the outcome is unknown (the save was applied but answered Unavailable)", () => {
    const applied = () => makeWorld({ ...stocked(5), blips: new Map<number, Blip>([[1, "applied"]]) })

    it("reports the error although the hold exists", () => {
      const world = applied()
      const { output } = sagaOf(world, () => reserveStock(o1, lineA), "succeed")
      expect(output).toEqual(ok(err(expect.objectContaining({ tag: "Unavailable" }))))
      expect(world.activeHolds()).toHaveLength(1)
    })

    it("still registers the release, because releasing a hold that was never taken is a safe no-op", () => {
      const world = applied()
      sagaOf(world, () => reserveStock(o1, lineA), "fail")
      expect(world.activeHolds()).toEqual([])
    })
  })
})

describe("releaseStock and commitStock", () => {
  const reserved = (world: ReturnType<typeof makeWorld>): ReservedHold => {
    const { output } = sagaOf(world, () => reserveStock(o1, lineA), "succeed")
    if (!output.ok || !output.value.ok) throw new Error("fixture: the reservation failed")
    return output.value.value
  }
  const run = (body: () => Generator<Request, unknown, unknown>, world: ReturnType<typeof makeWorld>) =>
    drive(defineWorkflow({ name: "t.run" }, body), undefined, world.respond).output

  it("release is idempotent and frees the units", () => {
    const world = makeWorld(stocked(5))
    const hold = reserved(world)
    expect(run(() => releaseStock(hold), world)).toMatchObject({ ok: true })
    expect(run(() => releaseStock(hold), world)).toMatchObject({ ok: true })
    expect(world.stockItem("sku-a")?.holds).toEqual([])
  })

  it("releasing a hold that was never taken is a no-op", () => {
    const world = makeWorld(stocked(5))
    const hold: StockHold = { holdId: holdId("o-9:sku-a"), orderId: orderId("o-9"), quantity: quantity(1), sku: skuA }
    expect(run(() => releaseStock(hold), world)).toMatchObject({ ok: true })
  })

  it("commit takes the units out of the warehouse, and is idempotent", () => {
    const world = makeWorld(stocked(5))
    const hold = reserved(world)
    expect(run(() => commitStock(hold), world)).toMatchObject({ ok: true })
    expect(run(() => commitStock(hold), world)).toMatchObject({ ok: true })
    expect(world.stockItem("sku-a")).toMatchObject({ onHand: 3, holds: [] })
  })

  it("a committed hold can no longer be released", () => {
    const world = makeWorld(stocked(5))
    const hold = reserved(world)
    run(() => commitStock(hold), world)
    expect(run(() => releaseStock(hold), world)).toMatchObject({ ok: false, error: { tag: "HoldAlreadyCommitted" } })
  })

  it("commit demands a ReservedHold: a plain hold does not compile", () => {
    const plain: StockHold = { holdId: holdId("h"), orderId: o1, quantity: quantity(1), sku: skuA }
    // @ts-expect-error only `reserveStock` mints a ReservedHold
    expect(typeof commitStock(plain).next).toBe("function")
  })
})
