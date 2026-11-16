import { For } from "solid-js"

const ROWS = 5
const ROW_INDEX = Array.from({ length: ROWS }, (_, index) => index)

// A small symmetric meter. The centre bars lead, the outer bars follow, so a
// quiet room reads as a calm centre rather than an empty row.
const SHAPE = [0.35, 0.6, 0.85, 1, 1, 0.85, 0.6, 0.35] as const

export function Waveform(props: { level: number; reduced?: boolean; dimmed?: boolean }) {
  const value = () => (Number.isFinite(props.level) ? Math.max(0, Math.min(1, props.level)) : 0)

  return (
    <div
      class="m-voice-bars"
      data-component="voice-bars"
      data-reduced={props.reduced ? "true" : undefined}
      data-dimmed={props.dimmed ? "true" : undefined}
      aria-hidden="true"
    >
      <For each={SHAPE}>
        {(weight) => {
          const filled = () => Math.round(value() * weight * ROWS)
          return (
            <span class="m-voice-bar">
              <For each={ROW_INDEX}>
                {(row) => <span class="m-voice-square" data-filled={row < filled() ? "true" : "false"} />}
              </For>
            </span>
          )
        }}
      </For>
    </div>
  )
}
