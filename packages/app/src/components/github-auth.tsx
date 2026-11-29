import { createSignal, Show } from "solid-js"
import { Icon } from "@opencode-ai/ui/icon"
import { ButtonV2 } from "@opencode-ai/ui/v2/button-v2"
import { LoaderV2 } from "@opencode-ai/ui/v2/loader-v2"
import { useLanguage } from "@/context/language"
import { usePlatform, type AuthProvider, type GitHubAuthStatus } from "@/context/platform"

// The first-run gate and the account control both observe the same session;
// this window event lets one side tell the other that it changed.
export const GITHUB_AUTH_CHANGED_EVENT = "omnia-auth-changed"

export function notifyGitHubAuthChanged(): void {
  window.dispatchEvent(new Event(GITHUB_AUTH_CHANGED_EVENT))
}

const PROVIDERS: readonly AuthProvider[] = ["github", "google"]

const COPY = {
  github: {
    continue: "ui.github.continue",
    waiting: "ui.github.waiting",
  },
  google: {
    continue: "ui.google.continue",
    waiting: "ui.google.waiting",
  },
} as const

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

export function SignInButton(props: {
  provider: AuthProvider
  variant?: "contrast" | "outline"
  disabled?: boolean
  onSignedIn?: (status: GitHubAuthStatus) => void
  onError?: (error: unknown) => void
}) {
  const platform = usePlatform()
  const language = useLanguage()
  const auth = platform.auth
  if (auth === undefined) return null

  const [busy, setBusy] = createSignal(false)
  const copy = COPY[props.provider]

  const signIn = async () => {
    if (busy()) return
    setBusy(true)
    try {
      const status = await auth.signIn(props.provider)
      notifyGitHubAuthChanged()
      props.onSignedIn?.(status)
    } catch (error) {
      props.onError?.(error)
    } finally {
      setBusy(false)
    }
  }

  return (
    <ButtonV2
      variant={props.variant ?? "contrast"}
      size="large"
      class="min-w-48 justify-center"
      disabled={busy() || props.disabled === true}
      onClick={() => void signIn()}
    >
      <Show when={!busy()} fallback={<LoaderV2 width={16} height={16} />}>
        <Icon name={props.provider} size="small" />
      </Show>
      <span>{busy() ? language.t(copy.waiting) : language.t(copy.continue)}</span>
    </ButtonV2>
  )
}

export function GitHubSignInButton(props: {
  disabled?: boolean
  onSignedIn?: (status: GitHubAuthStatus) => void
  onError?: (error: unknown) => void
}) {
  return <SignInButton provider="github" variant="contrast" {...props} />
}

export function GoogleSignInButton(props: {
  disabled?: boolean
  onSignedIn?: (status: GitHubAuthStatus) => void
  onError?: (error: unknown) => void
}) {
  return <SignInButton provider="google" variant="outline" {...props} />
}

export function SignInOptions(props: {
  disabled?: boolean
  onSignedIn?: (status: GitHubAuthStatus) => void
  onError?: (error: unknown) => void
}) {
  return (
    <div class="flex flex-col items-stretch gap-2">
      {PROVIDERS.map((provider) => (
        <SignInButton
          provider={provider}
          variant={provider === "github" ? "contrast" : "outline"}
          disabled={props.disabled}
          onSignedIn={props.onSignedIn}
          onError={props.onError}
        />
      ))}
    </div>
  )
}
