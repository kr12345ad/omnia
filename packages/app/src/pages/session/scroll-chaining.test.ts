import { expect, test } from "bun:test"
import { scrollKeyOwner } from "@opencode-ai/ui/scroll-view"

function scrollable(tag = "div") {
  const element = document.createElement(tag)
  element.setAttribute("data-scrollable", "")
  return element
}

function metrics(element: HTMLElement, top: number, clientHeight = 100, scrollHeight = 400) {
  Object.defineProperty(element, "scrollTop", { value: top, writable: true, configurable: true })
  Object.defineProperty(element, "clientHeight", { value: clientHeight, configurable: true })
  Object.defineProperty(element, "scrollHeight", { value: scrollHeight, configurable: true })
  return element
}

test("hands a key to the nearest nested scroller that can still move", () => {
  const root = metrics(scrollable(), 0)
  const middle = metrics(scrollable(), 50)
  const inner = metrics(scrollable(), 300, 100, 400)
  const target = document.createElement("span")

  root.append(middle)
  middle.append(inner)
  inner.append(target)
  document.body.append(root)

  // The innermost region is at its bottom, so PageDown belongs to the middle.
  expect(scrollKeyOwner(root, target, "page-down")).toBe(middle)
  expect(scrollKeyOwner(root, target, "page-up")).toBe(inner)
  expect(scrollKeyOwner(root, target, "home")).toBe(inner)
  expect(scrollKeyOwner(root, target, "end")).toBe(middle)

  root.remove()
})

test("falls back to the transcript when every nested scroller is exhausted", () => {
  const root = metrics(scrollable(), 100)
  const middle = metrics(scrollable(), 300, 100, 400)
  const inner = metrics(scrollable(), 300, 100, 400)
  const target = document.createElement("span")

  root.append(middle)
  middle.append(inner)
  inner.append(target)
  document.body.append(root)

  expect(scrollKeyOwner(root, target, "page-down")).toBe(root)
  expect(scrollKeyOwner(root, target, "end")).toBe(root)

  root.remove()
})

test("leaves a scrollable outside the transcript in charge of its own keys", () => {
  const root = metrics(scrollable(), 0)
  const foreign = metrics(scrollable(), 0)
  const target = document.createElement("span")

  foreign.append(target)
  document.body.append(root, foreign)

  expect(scrollKeyOwner(root, target, "page-down")).toBe(foreign)

  root.remove()
  foreign.remove()
})

test("keeps a key on the transcript when the target is directly inside it", () => {
  const root = metrics(scrollable(), 0)
  const target = document.createElement("span")
  root.append(target)
  document.body.append(root)

  expect(scrollKeyOwner(root, target, "page-down")).toBe(root)

  root.remove()
})
