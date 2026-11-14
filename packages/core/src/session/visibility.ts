/**
 * Sessions Omnia creates for its own background work (currently recipe
 * refinement) are never part of the user's conversation list. Keep the marker
 * in one place so every server query, store reducer, and renderer applies the
 * same rule.
 */
export function isInternalSessionMetadata(metadata: unknown): boolean {
  if (typeof metadata !== "object" || metadata === null || Array.isArray(metadata)) return false
  const omnia = (metadata as Record<string, unknown>).omnia
  if (typeof omnia !== "object" || omnia === null || Array.isArray(omnia)) return false
  return (omnia as Record<string, unknown>).recipeRefine === true
}

export function isInternalSession(session: { metadata?: unknown }): boolean {
  return isInternalSessionMetadata(session.metadata)
}
