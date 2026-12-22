import { describe, expect, it } from "vitest"
import { errorMessage, parseClientMessage } from "../../../core/live/index.ts"
import { o1 } from "./fixtures.ts"

describe("parseClientMessage", () => {
  it("decodes the three client messages", () => {
    expect(parseClientMessage('{"type":"subscribe","orderId":"o-1"}')).toEqual({ ok: true, value: { type: "subscribe", orderId: o1 } })
    expect(parseClientMessage('{"type":"unsubscribe","orderId":"o-1"}')).toEqual({ ok: true, value: { type: "unsubscribe", orderId: o1 } })
    expect(parseClientMessage('{"type":"cancel","orderId":"o-1","reason":"customer"}')).toEqual({
      ok: true,
      value: { type: "cancel", orderId: o1, reason: "customer" },
    })
  })

  it.each([
    ["not JSON", "{nope"],
    ["not an object", "[1]"],
    ["no order id", '{"type":"subscribe"}'],
    ["an empty order id", '{"type":"subscribe","orderId":""}'],
    ["a numeric order id", '{"type":"subscribe","orderId":7}'],
    ["an unknown type", '{"type":"shout","orderId":"o-1"}'],
    ["a cancel without a reason", '{"type":"cancel","orderId":"o-1"}'],
    ["a cancel with an unknown reason", '{"type":"cancel","orderId":"o-1","reason":"bored"}'],
  ])("refuses a frame that is %s", (_name, text) => {
    expect(parseClientMessage(text)).toMatchObject({ ok: false, error: { tag: "InvalidMessage" } })
  })
})

describe("errorMessage", () => {
  it("names the order only when there is one", () => {
    expect(errorMessage("X", "m")).toEqual({ type: "error", code: "X", message: "m" })
    expect(errorMessage("X", "m", o1)).toEqual({ type: "error", code: "X", message: "m", orderId: o1 })
  })
})
