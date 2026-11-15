import { For, type Component } from "solid-js"

const COLUMNS = 96
const ROWS = 5

export function waveformSquares(level: number, rows = ROWS) {
  const value = Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0
  return Math.round(value * rows)
}

/** A fixed-width history so the waveform does not jump when it first appears. */
export function voiceWaveformLevels(history: readonly number[], columns = COLUMNS) {
  const recent = history.slice(-columns)
  const padding = Math.max(0, columns - recent.length)
  return [
    ...Array.from({ length: padding }, () => 0),
    ...recent.map((value) => (Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0)),
  ]
}

/**
 * The live voice level as small stacked squares: one column per recent audio
 * sample, one square per level step. It is deliberately not a smooth graph; the
 * composer is a text surface and this is the one place a tiny bit of signal is
 * useful. It updates from the microphone analyser, not a decorative loop.
 */
export const VoiceWaveform: Component<{
  levels: readonly number[]
  active?: boolean
  class?: string
}> = (props) => {
  const levels = () => voiceWaveformLevels(props.levels)
  return (
    <div
      data-component="prompt-input-v2-waveform"
      aria-hidden="true"
      class={`flex h-8 w-full min-w-0 items-end ${props.class ?? ""}`}
    >
      <For each={levels()}>
        {(level) => {
          const filled = () => waveformSquares(level)
          return (
            <span class="flex h-full min-w-0 flex-1 flex-col-reverse items-center justify-start gap-0.5">
              <For each={Array.from({ length: ROWS })}>
                {(_, row) => (
                  <span
                    class="size-1 rounded-[1px]"
                    classList={{
                      "bg-v2-icon-icon-accent": row() < filled() && props.active !== false,
                      "bg-v2-icon-icon-muted opacity-60": row() < filled() && props.active === false,
                      "bg-v2-icon-icon-muted opacity-20": row() >= filled(),
                    }}
                  />
                )}
              </For>
            </span>
          )
        }}
      </For>
    </div>
  )
}
