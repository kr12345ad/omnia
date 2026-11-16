import { Show } from "solid-js"
import { Spinner } from "../components/ui"
import type { AppScreenProps } from "./types"

export function ConnectionScreen(props: AppScreenProps) {
  const state = () => props.app.store.connectionState
  const failed = () => state() === "failed" || state() === "auth"
  const connecting = () => state() === "connecting" || state() === "reconnecting"

  const retry = () => {
    void props.app.reconnect().catch(() => undefined)
  }

  const pairAgain = () => {
    props.app.disconnect()
  }

  return (
    <div class="m-app" style={{ "justify-content": "center", padding: "0 28px" }}>
      <div style={{ display: "flex", "flex-direction": "column", gap: "10px", "align-items": "center", "text-align": "center" }}>
        <div
          style={{
            display: "grid",
            "place-items": "center",
            width: "56px",
            height: "56px",
            "border-radius": "16px",
            background: "var(--m-bg-elevated)",
            color: "var(--m-text)",
          }}
        >
          <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.6">
            <path d="M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z" />
            <path d="M10 18h4" stroke-linecap="round" />
          </svg>
        </div>
        <h1 class="m-title" style={{ "font-size": "20px", "margin-top": "8px" }}>
          {failed() ? "Can't reach your desktop" : "Reconnecting to your desktop"}
        </h1>
        <p class="m-small m-muted" style={{ "max-width": "300px", "line-height": "1.5" }}>
          <Show
            when={failed()}
            fallback={
              <>
                Your sessions are still on your desktop. This usually takes a few seconds.
              </>
            }
          >
            Check that Omnia is open on your desktop and that both devices are on the same network.
          </Show>
        </p>
        <Show when={props.app.store.error}>
          {(message) => (
            <p class="m-small" role="alert" style={{ color: "var(--m-danger)", "max-width": "300px", "line-height": "1.5" }}>
              {message()}
            </p>
          )}
        </Show>
        <Show when={connecting()}>
          <div class="m-inline m-small m-muted" role="status" style={{ "margin-top": "8px" }}>
            <Spinner />
            <span>Connecting over WebRTC</span>
          </div>
        </Show>
        <Show when={failed()}>
          <div style={{ display: "flex", "flex-direction": "column", gap: "10px", width: "100%", "max-width": "320px", "margin-top": "14px" }}>
            <button type="button" class="m-primary" onClick={retry}>
              Try again
            </button>
            <button type="button" class="m-secondary" onClick={pairAgain}>
              Scan a new code
            </button>
          </div>
        </Show>
        <Show when={connecting()}>
          <button
            type="button"
            class="m-small m-muted"
            style={{ "margin-top": "10px", background: "transparent", border: 0, "text-decoration": "underline", "text-underline-offset": "3px" }}
            onClick={pairAgain}
          >
            Use a different desktop
          </button>
        </Show>
      </div>
    </div>
  )
}
