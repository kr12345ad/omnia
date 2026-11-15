/**
 * The question dock sizes itself against the session transcript. `document`
 * can contain several ScrollViews (the sidebar, a dialog list, file tabs), and
 * querying the first `.scroll-view__viewport` measured whichever one mounted
 * first instead of the timeline. That made the dock grow past the visible
 * transcript and resize the main scroll area while it was being read.
 */
export function findTimelineScroller(doc: Document): HTMLElement | undefined {
  const content = doc.querySelector("[data-timeline-virtual-content]")
  if (!(content instanceof HTMLElement)) return
  return content.closest<HTMLElement>(".scroll-view__viewport") ?? undefined
}
