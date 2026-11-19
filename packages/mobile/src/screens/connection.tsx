import { Show } from "solid-js"
import { Spinner } from "../components/ui"
import type { AppScreenProps } from "./types"

export function ConnectionScreen(props: AppScreenProps) {
  const state = () => props.app.store.connectionState
  const failed = () => state() === "failed" || state() === "auth"
  const reconnecting = () => state() === "reconnecting"

  const retry = () => {
    void props.app.reconnect().catch(() => undefined)
  }

  const pairAgain = () => {
    props.app.disconnect()
  }

  return (
    <div
      class="m-app"
      style={{
        "justify-content": "center",
        padding: "calc(24px + var(--m-safe-top)) 28px calc(24px + var(--m-safe-bottom))",
      }}
    >
      <div
        style={{
          display: "flex",
          "flex-direction": "column",
          gap: "12px",
          "align-items": "center",
          "text-align": "center",
          width: "100%",
          "max-width": "320px",
          margin: "auto",
        }}
      >
        <Show
          when={failed()}
          fallback={
            <>
              <Spinner />
              <p role="status" class="m-small" style={{ margin: "0", color: "var(--m-text-secondary)" }}>
                {reconnecting() ? "Reconnecting" : "Connecting"}
              </p>
              <button
                type="button"
                onClick={pairAgain}
                aria-label="Cancel connection"
                style={{
                  display: "flex",
                  "align-items": "center",
                  "justify-content": "center",
                  "min-height": "44px",
                  padding: "0 16px",
                  border: "0",
                  background: "transparent",
                  color: "var(--m-text-secondary)",
                  "font-size": "15px",
                  "font-weight": "500",
                }}
              >
                Cancel
              </button>
            </>
          }
        >
          <p role="alert" class="m-small" style={{ margin: "0", color: "var(--m-text-secondary)" }}>
            Could not connect.
          </p>
          <div style={{ display: "flex", "flex-direction": "column", gap: "8px", width: "100%", "margin-top": "8px" }}>
            <button type="button" class="m-primary" onClick={retry} aria-label="Try connecting again">
              Try again
            </button>
            <button type="button" class="m-secondary" onClick={pairAgain} aria-label="Pair with a new code">
              New code
            </button>
          </div>
        </Show>
      </div>
    </div>
  )
}
