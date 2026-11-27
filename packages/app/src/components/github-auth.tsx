import type { AuthProvider, GitHubAuthStatus } from "@/context/platform"

// The first-run gate and the account control both observe the same session;
// this window event lets one side tell the other that it changed.
export const GITHUB_AUTH_CHANGED_EVENT = "omnia-auth-changed"

export function notifyGitHubAuthChanged(): void {
  window.dispatchEvent(new Event(GITHUB_AUTH_CHANGED_EVENT))
}

function providerOf(status: GitHubAuthStatus | undefined): AuthProvider {
  return status?.profile?.provider === "google" ? "google" : "github"
}

/**
 * What the account menu should call this session. A managed build never mints
 * an OAuth credential, so a session written before the method existed is still
 * a work account there.
 */
export function accountKind(
  status: GitHubAuthStatus | undefined,
  managed: boolean,
): "work" | "gh" | "github" | "google" {
  if (status?.method === "enterprise" || (status?.method === undefined && managed)) return "work"
  if (status?.method === "gh") return "gh"
  return providerOf(status) === "google" ? "google" : "github"
}

