import { For, type Component } from "solid-js"

const ROWS = 5
// A small, symmetric meter: the centre bars lead, the outer bars follow. The
// shape is fixed so the surface reads as a voice level, not a scrolling graph.
const SHAPE = [0.35, 0.6, 0.85, 1, 1, 0.85, 0.6, 0.35] as const

export function waveformSquares(level: number, weight = 1, rows = ROWS) {
  const value = Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0
  return Math.round(value * weight * rows)
}

/**
 * The live voice level as six small stacked-square bars, centered in the
 * composer. It is deliberately not a full-width graph: the box is a text
 * surface, and this is the one place a tiny bit of signal is useful.
 */
export const VoiceWaveform: Component<{
  level: number
  active?: boolean
  class?: string
}> = (props) => {
  return (
    <div
      data-component="prompt-input-v2-waveform"
      aria-hidden="true"
      class={`flex h-8 items-center justify-center gap-1.5 ${props.class ?? ""}`}
    >
      <For each={SHAPE}>
        {(weight) => {
          const filled = () => waveformSquares(props.level, weight)
          return (
            <span class="flex h-full w-1 flex-col-reverse items-center justify-start gap-0.5">
              <For each={Array.from({ length: ROWS })}>
                {(_, row) => (
                  <span
                    class="size-1 rounded-[1px] transition-opacity duration-100 ease-out motion-reduce:transition-none"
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
