/** Accept /approve/<token>, /approvals/<token>, or ?token=<token>. */
export function approvalTokenFromLocation(input: { pathname: string; search: string }): string | undefined {
  const search = new URLSearchParams(input.search.startsWith("?") ? input.search.slice(1) : input.search)
  const query = search.get("token")?.trim()
  if (query) return query
  const match = input.pathname.match(/\/(?:approvals?|approve)\/([^/]+)\/?$/)
  const raw = match?.[1]
  if (raw === undefined) return undefined
  try {
    return decodeURIComponent(raw).trim() || undefined
  } catch {
    return undefined
  }
}
