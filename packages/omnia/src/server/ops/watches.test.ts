import { describe, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { EventBus } from "../events"
import { WatchStore } from "./watches"

function tempDir() {
  return mkdtempSync(join(tmpdir(), "omnia-watches-"))
}

describe("watches", () => {
  test("a file watch triggers at most once per change", async () => {
    const dir = tempDir()
    const file = join(dir, "watched.txt")
    writeFileSync(file, "one")
    let now = 1_000
    const events = new EventBus({ serverId: "test", now: () => now })
    const store = new WatchStore({ file: join(dir, "watches.json"), now: () => now, events })
    const watch = store.create({ kind: "file", target: file, intervalSeconds: 1, sessionId: "session-1" })
    expect(watch.target).toBe(file)

    now += 1_000
    expect(await store.poll()).toHaveLength(0) // baseline, not a change

    writeFileSync(file, "two")
    now += 1_000
    const triggered = await store.poll()
    expect(triggered).toHaveLength(1)
    expect(triggered[0]?.reason).toBe("changed")

    now += 1_000
    expect(await store.poll()).toHaveLength(0) // same hash

    writeFileSync(file, "three")
    now += 1_000
    expect(await store.poll()).toHaveLength(1)
    expect(events.since(0).filter((event) => event.type === "watch.triggered")).toHaveLength(2)
  })

  test("an interval watch triggers once per interval", async () => {
    const dir = tempDir()
    let now = 0
    const events = new EventBus({ serverId: "test", now: () => now })
    const store = new WatchStore({ file: join(dir, "watches.json"), now: () => now, events })
    store.create({ kind: "interval", target: "tick", intervalSeconds: 5, sessionId: "s" })
    now = 4_999
    expect(await store.poll()).toHaveLength(0)
    now = 5_000
    expect(await store.poll()).toHaveLength(1)
    now = 9_000
    expect(await store.poll()).toHaveLength(0)
    now = 10_000
    expect(await store.poll()).toHaveLength(1)
  })

  test("file targets are canonicalized and unknown files are refused", () => {
    const dir = tempDir()
    const file = join(dir, "watched.txt")
    writeFileSync(file, "one")
    const store = new WatchStore({ file: join(dir, "watches.json") })
    const watch = store.create({ kind: "file", target: join(dir, "..", dir.split("/").at(-1)!, "watched.txt") })
    expect(watch.target).toBe(file)
    expect(() => store.create({ kind: "file", target: join(dir, "missing.txt") })).toThrow()
    expect(() => store.create({ kind: "url", target: "file:///etc/passwd" })).toThrow()
  })
})
