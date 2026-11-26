import { describe, expect, test } from "bun:test"
import type { GlobalEvent } from "@opencode-ai/sdk/v2/client"
import {
  MOBILE_SERVER_ORIGIN,
  MOBILE_SERVER_URL,
  abortSession,
  createMobileClient,
  createSession,
  isAutoModel,
  listMessages,
  listProjects,
  listSessions,
  mergeSessions,
  orderSessions,
  promptParts,
  resolveModel,
  sendPrompt,
  subscribe,
  upsertSession,
  usableDirectory,
  type MobileClient,
  type ModelChoice,
  type SessionSummary,
} from "./api"

function summary(id: string, updated: number, title = id): SessionSummary {
  return { id, title, updated }
}

function recordingClient() {
  const requests: Request[] = []
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    requests.push(request)
    const url = new URL(request.url)
    if (url.pathname === "/project") {
      return Response.json([{ worktree: "/" }, { worktree: "/Users/me/project" }])
    }
    if (url.pathname === "/session" && request.method === "GET") {
      return Response.json([
        { id: "older", title: "Older", directory: "/Users/me/project", time: { created: 1, updated: 1 } },
        { id: "newer", title: "Newer", directory: "/Users/me/project", time: { created: 2, updated: 9 } },
      ])
    }
    if (url.pathname === "/session" && request.method === "POST") {
      return Response.json({
        id: "created",
        title: "Created",
        directory: "/Users/me/project",
        time: { created: 3, updated: 3 },
      })
    }
    if (url.pathname.endsWith("/message") && request.method === "GET") {
      return Response.json([])
    }
    if (url.pathname.endsWith("/message") && request.method === "POST") {
      return Response.json({ info: {}, parts: [] })
    }
    return new Response(null, { status: 204 })
  }) as typeof fetch
  return { client: createMobileClient(fetchImpl), requests }
}

describe("usableDirectory", () => {
  test("never accepts the synthetic root", () => {
    expect(usableDirectory(undefined)).toBeUndefined()
    expect(usableDirectory("")).toBeUndefined()
    expect(usableDirectory("/")).toBeUndefined()
    expect(usableDirectory(" / ")).toBeUndefined()
    expect(usableDirectory("///")).toBeUndefined()
    expect(usableDirectory("/Users/me/project")).toBe("/Users/me/project")
  })
})

describe("session ordering and merging", () => {
  test("orders by most recently updated", () => {
    expect(orderSessions([summary("a", 1), summary("b", 3), summary("c", 2)]).map((session) => session.id)).toEqual([
      "b",
      "c",
      "a",
    ])
  })

  test("keeps the current session during a refresh", () => {
    const merged = mergeSessions([summary("a", 1), summary("b", 2)], summary("current", 10))
    expect(merged.map((session) => session.id)).toEqual(["current", "b", "a"])
  })

  test("session.created followed by session.updated replaces the row", () => {
    const created = upsertSession([], summary("a", 1, "First"))
    const updated = upsertSession(created, summary("a", 5, "Updated"))
    expect(updated).toHaveLength(1)
    expect(updated[0]?.title).toBe("Updated")
    expect(updated[0]?.updated).toBe(5)
  })

  test("an upsert reorders the list", () => {
    const updated = upsertSession([summary("a", 5), summary("b", 1)], summary("b", 9))
    expect(updated.map((session) => session.id)).toEqual(["b", "a"])
  })
})

describe("model fallback", () => {
  const models: ModelChoice[] = [
    { providerID: "p1", providerName: "P1", modelID: "m1", modelName: "M1" },
    { providerID: "p2", providerName: "P2", modelID: "m2", modelName: "M2" },
  ]

  test("keeps a saved model that still exists", () => {
    expect(resolveModel(models, { providerID: "p2", modelID: "m2" })).toEqual({
      providerID: "p2",
      modelID: "m2",
    })
  })

  test("falls back to the first model when the saved one is stale", () => {
    expect(resolveModel(models, { providerID: "old", modelID: "gone" })).toEqual({
      providerID: "p1",
      modelID: "m1",
    })
  })

  test("clears the model when the desktop returns none", () => {
    expect(resolveModel([], { providerID: "p1", modelID: "m1" })).toBeUndefined()
  })

  test("keeps a saved Auto choice instead of falling back to the first model", () => {
    expect(resolveModel(models, { providerID: "", modelID: "auto" })).toEqual({
      providerID: "",
      modelID: "auto",
    })
    expect(isAutoModel(resolveModel(models, { providerID: "", modelID: "auto" }))).toBe(true)
  })
})

describe("SDK requests", () => {
  test("every session request uses the tunneled fetch and never sends the synthetic root", async () => {
    const { client, requests } = recordingClient()
    await listProjects(client)
    await listSessions(client, "/")
    await createSession(client, "/")
    await listMessages(client, "session", "/")
    await sendPrompt(client, { sessionID: "session", directory: "/", text: "hello" })
    await abortSession(client, "session", "/")

    expect(requests).toHaveLength(6)
    for (const request of requests) {
      const url = new URL(request.url)
      expect(url.origin).toBe(MOBILE_SERVER_ORIGIN)
      expect(url.searchParams.get("directory")).toBeNull()
    }
  })

  test("a real directory is forwarded", async () => {
    const { client, requests } = recordingClient()
    await listSessions(client, "/Users/me/project")
    expect(new URL(requests[0]!.url).searchParams.get("directory")).toBe("/Users/me/project")
  })

  test("sendPrompt sends attachments as file parts after the text", async () => {
    const { client, requests } = recordingClient()
    await sendPrompt(client, {
      sessionID: "session",
      text: "look at this",
      attachments: [{ filename: "photo.png", mime: "image/png", url: "data:image/png;base64,AAAA" }],
    })

    const body = (await requests[0]!.json()) as { parts: unknown[] }
    expect(body.parts).toEqual([
      { type: "text", text: "look at this" },
      { type: "file", mime: "image/png", filename: "photo.png", url: "data:image/png;base64,AAAA" },
    ])
  })

  test("promptParts keeps an attachment-only prompt valid", () => {
    expect(
      promptParts({
        text: "   ",
        attachments: [{ filename: "a.txt", mime: "text/plain", url: "data:text/plain;base64,QQ==" }],
      }),
    ).toEqual([{ type: "file", mime: "text/plain", filename: "a.txt", url: "data:text/plain;base64,QQ==" }])
  })

  test("the event stream uses the tunneled fetch", async () => {
    const requests: Request[] = []
    const payload = JSON.stringify({
      directory: "/",
      payload: { id: "event-1", type: "server.connected", properties: {} },
    })
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(new Request(input, init))
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(`data: ${payload}\n\n`))
            controller.close()
          },
        }),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      )
    }) as typeof fetch
    const client = createMobileClient(fetchImpl)
    const events: GlobalEvent[] = []
    await subscribe(client, new AbortController().signal, (event) => events.push(event))
    expect(requests).toHaveLength(1)
    expect(new URL(requests[0]!.url).origin).toBe(MOBILE_SERVER_ORIGIN)
    expect(events).toHaveLength(1)
  })

  test("the event stream does not retry an auth failure", async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls += 1
      return new Response("Unauthorized", { status: 401, statusText: "Unauthorized" })
    }) as unknown as typeof fetch
    const client = createMobileClient(fetchImpl)
    const error = await subscribe(client, new AbortController().signal, () => {}).catch((cause) => cause)
    expect(calls).toBe(1)
    expect(String(error)).toContain("401")
  })

  test("listProjects drops the synthetic root and sorts sessions by updated", async () => {
    const { client } = recordingClient()
    expect(await listProjects(client)).toEqual(["/Users/me/project"])
    expect((await listSessions(client)).map((session) => session.id)).toEqual(["newer", "older"])
  })
})

describe("client construction", () => {
  test("has no cloud server origin by default", () => {
    const client: MobileClient = createMobileClient(
      (() => Promise.reject(new Error("unused"))) as unknown as typeof fetch,
    )
    expect(client).toBeDefined()
    expect(MOBILE_SERVER_URL).toBe("http://127.0.0.1")
    expect(MOBILE_SERVER_ORIGIN).toBe("http://127.0.0.1")
  })
})
