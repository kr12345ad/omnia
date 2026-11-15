import { expect, test } from "bun:test"
import { findTimelineScroller } from "./timeline-scroller"

test("finds the transcript viewport instead of the first ScrollView in the document", () => {
  const sidebar = document.createElement("div")
  sidebar.className = "scroll-view__viewport"
  const timeline = document.createElement("div")
  timeline.className = "scroll-view__viewport"
  const content = document.createElement("div")
  content.setAttribute("data-timeline-virtual-content", "")

  timeline.append(content)
  document.body.append(sidebar, timeline)

  expect(findTimelineScroller(document)).toBe(timeline)

  sidebar.remove()
  timeline.remove()
})

test("reports no timeline while a new session is mounted", () => {
  expect(findTimelineScroller(document)).toBeUndefined()
})
