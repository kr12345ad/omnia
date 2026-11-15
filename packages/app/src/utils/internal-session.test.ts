import { describe, expect, test } from "bun:test"
import {
  internalSessionIDs,
  isInternalSessionTree,
  sessionVisibility,
  type InternalSessionNode,
} from "./internal-session"

const session = (input: InternalSessionNode): InternalSessionNode => input

const lookup = (sessions: InternalSessionNode[]) => {
  const map = new Map(sessions.map((item) => [item.id, item]))
  return (id: string) => map.get(id)
}

describe("sessionVisibility", () => {
  test("a normal root session is visible", () => {
    const sessions = [session({ id: "ses_user", parentID: undefined })]
    expect(sessionVisibility("ses_user", lookup(sessions))).toBe("visible")
    expect(isInternalSessionTree("ses_user", lookup(sessions))).toBe(false)
  })

  test("a recipe-refinement root is internal", () => {
    const sessions = [session({ id: "ses_refine", metadata: { omnia: { recipeRefine: true } } })]
    expect(sessionVisibility("ses_refine", lookup(sessions))).toBe("internal")
    expect(isInternalSessionTree("ses_refine", lookup(sessions))).toBe(true)
  })

  test("a child of an internal session is internal", () => {
    const sessions = [
      session({ id: "ses_refine", metadata: { omnia: { recipeRefine: true } } }),
      session({ id: "ses_child", parentID: "ses_refine" }),
      session({ id: "ses_grandchild", parentID: "ses_child" }),
    ]
    expect(sessionVisibility("ses_child", lookup(sessions))).toBe("internal")
    expect(sessionVisibility("ses_grandchild", lookup(sessions))).toBe("internal")
  })

  test("a child of a visible session stays visible in the tree", () => {
    const sessions = [
      session({ id: "ses_root" }),
      session({ id: "ses_child", parentID: "ses_root" }),
    ]
    expect(sessionVisibility("ses_child", lookup(sessions))).toBe("visible")
  })

  test("an unloaded session is unknown, not visible", () => {
    const sessions = [session({ id: "ses_refine", metadata: { omnia: { recipeRefine: true } } })]
    expect(sessionVisibility("ses_unknown", lookup(sessions))).toBe("unknown")
    // The child exists but its parent has not loaded: still unknown.
    const child = [session({ id: "ses_child", parentID: "ses_refine" })]
    expect(sessionVisibility("ses_child", lookup(child))).toBe("unknown")
  })

  test("a parent cycle resolves as unknown instead of looping", () => {
    const sessions = [session({ id: "ses_a", parentID: "ses_b" }), session({ id: "ses_b", parentID: "ses_a" })]
    expect(sessionVisibility("ses_a", lookup(sessions))).toBe("unknown")
  })
})

describe("internalSessionIDs", () => {
  test("includes internal roots and every descendant", () => {
    const hidden = internalSessionIDs([
      session({ id: "ses_user" }),
      session({ id: "ses_refine", metadata: { omnia: { recipeRefine: true } } }),
      session({ id: "ses_child", parentID: "ses_refine" }),
      session({ id: "ses_grandchild", parentID: "ses_child" }),
      session({ id: "ses_other", parentID: "ses_user" }),
    ])
    expect([...hidden].sort()).toEqual(["ses_child", "ses_grandchild", "ses_refine"])
  })
})
