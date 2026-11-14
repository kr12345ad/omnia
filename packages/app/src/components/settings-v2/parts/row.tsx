import type { Component, JSX } from "solid-js"
import "../settings-v2.css"

export interface SettingsRowV2Props {
  title: string | JSX.Element
  description: string | JSX.Element
  children: JSX.Element
  /** Stack complex controls below the copy instead of squeezing it sideways. */
  layout?: "row" | "stacked"
}

export const SettingsRowV2: Component<SettingsRowV2Props> = (props) => {
  return (
    <div data-component="settings-v2-row" data-layout={props.layout ?? "row"}>
      <div data-slot="settings-v2-row-copy">
        <div data-slot="settings-v2-row-title">{props.title}</div>
        <div data-slot="settings-v2-row-description">{props.description}</div>
      </div>
      <div data-slot="settings-v2-row-control">{props.children}</div>
    </div>
  )
}
