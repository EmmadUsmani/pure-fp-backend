import { afterEach, describe, expect, it } from "vitest"
import { createApp, socketRoute, type ListeningServer, type RawHandler, type SocketInfo } from "../../src/http/index.ts"
import { defineRequest, ok } from "../../src/core/index.ts"
import { handler } from "../../src/runtime/index.ts"

const Unused = defineRequest<Record<string, never>, never, number>()("test/Unused")

const servers: ListeningServer[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()))
})

const serve = async (
  route: Parameters<typeof socketRoute>[1],
  fetchHandlers: readonly RawHandler[] = [],
): Promise<{ readonly url: string; readonly base: string }> => {
  const server = await createApp([], { handlers: handler(Unused, async () => ok(0)), sockets: [socketRoute("/echo", route)], fetchHandlers }).listen(0)
  servers.push(server)
  return { url: `ws://127.0.0.1:${server.port}/echo`, base: `http://127.0.0.1:${server.port}` }
}

const open = (url: string): Promise<WebSocket> =>
  new Promise((resolve, reject) => {
    const socket = new WebSocket(url)
    socket.addEventListener("open", () => resolve(socket), { once: true })
    socket.addEventListener("error", () => reject(new Error("could not connect")), { once: true })
  })

const next = (socket: WebSocket): Promise<string> =>
  new Promise((resolve) => socket.addEventListener("message", ({ data }) => resolve(String(data)), { once: true }))

const closed = (socket: WebSocket): Promise<{ readonly code: number; readonly reason: string }> =>
  new Promise((resolve) => socket.addEventListener("close", ({ code, reason }) => resolve({ code, reason }), { once: true }))

describe("socketRoute", () => {
  it("hands the open socket to the route, with text in both directions", async () => {
    const { url } = await serve((socket) => {
      socket.onMessage((text) => void socket.send(text.toUpperCase()))
    })
    const client = await open(url)
    const reply = next(client)
    client.send("hello")
    expect(await reply).toBe("HELLO")
    client.close()
  })

  it("tells the route about the request and, when it ends, about the close from either side", async () => {
    const events: string[] = []
    let info: SocketInfo | undefined
    const { url } = await serve((socket, opened) => {
      info = opened
      socket.onClose(() => events.push("closed"))
      socket.onMessage((text) => {
        if (text === "bye") socket.close(4001, "done")
      })
    })
    const client = await open(`${url}?a=1`)
    expect(info?.url.pathname).toBe("/echo")
    expect(info?.url.searchParams.get("a")).toBe("1")
    expect(info?.remoteAddress).toMatch(/127\.0\.0\.1$/)

    const ended = closed(client)
    client.send("bye")
    expect(await ended).toEqual({ code: 4001, reason: "done" })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(events).toEqual(["closed"])

    const second = await open(url)
    second.close()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(events).toEqual(["closed", "closed"])
  })

  it("holds messages that arrive before the route listens, and keeps their order", async () => {
    const received: string[] = []
    const { url } = await serve(async (socket) => {
      await new Promise((resolve) => setTimeout(resolve, 50))
      socket.onMessage((text) => {
        received.push(text)
        if (received.length === 3) void socket.send(received.join(","))
      })
    })
    const client = await open(url)
    const reply = next(client)
    for (const text of ["a", "b", "c"]) client.send(text)
    expect(await reply).toBe("a,b,c")
    client.close()
  })

  it("sends frames in call order and rejects a send on a closed socket", async () => {
    const outcome: { sendAfterClose?: string } = {}
    const { url } = await serve((socket) => {
      socket.onMessage(() => {
        void socket.send("1")
        void socket.send("2")
        void socket.send("3")
      })
      socket.onClose(() => {
        socket.send("late").catch((error: unknown) => {
          outcome.sendAfterClose = (error as Error).message
        })
      })
    })
    const client = await open(url)
    const frames: string[] = []
    client.addEventListener("message", ({ data }) => frames.push(String(data)))
    client.send("go")
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(frames).toEqual(["1", "2", "3"])
    client.close()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(outcome.sendAfterClose).toBe("The socket is closed.")
  })

  it("closes the connection with 1011 when the route throws or rejects", async () => {
    const { url } = await serve(() => {
      throw new Error("no")
    })
    expect(await closed(await open(url))).toMatchObject({ code: 1011 })
    const rejecting = await serve(() => Promise.reject(new Error("no")))
    expect(await closed(await open(rejecting.url))).toMatchObject({ code: 1011 })
  })

  it("answers a plain request with 426, and is reached after the raw handlers", async () => {
    const { base, url } = await serve(() => undefined, [async (request) => (new URL(request.url).pathname === "/page" ? new Response("page") : undefined)])
    expect((await fetch(`${base}/echo`)).status).toBe(426)
    expect(await (await fetch(`${base}/page`)).text()).toBe("page")
    ;(await open(url)).close()
  })
})
