import type { ComponentProps } from "solid-js"

/**
 * What the billing API said about one capability.
 *
 * Kept so existing capability plumbing keeps its shape. Every feature is
 * entitled, so the decision is never consulted for rendering.
 */
export type PaywallCode = "granted" | "limit_reached" | "not_entitled" | "unknown"
export type PaywallMetering = "hard" | "soft"

export interface PaywallDecision {
  readonly code: PaywallCode
  /** `soft` means past a fair-use allowance but still working. */
  readonly metering?: PaywallMetering
  readonly used?: number
  readonly limit?: number
  readonly reason?: string
}

/**
 * The commercial half of the surface.
 *
 * Kept so existing call sites keep their shape. No offer is ever rendered.
 */
export interface PaywallOffer {
  /** Display name of the plan being offered, e.g. "Pro". */
  readonly plan?: string
  /** Fully formatted price label, e.g. "$15 a month". */
  readonly price?: string
  /** Overrides the default action label. */
  readonly action?: string
  readonly onUpgrade?: () => void
}

export interface PaywallProps extends Omit<ComponentProps<"div">, "title"> {
  /** Capability id from the billing API, e.g. `remote_shell`. */
  capability: string
  decision?: PaywallDecision
  offer?: PaywallOffer
  /** Omit to render a persistent surface; supply it to offer a dismiss control. */
  onDismiss?: () => void
}

/**
 * Every feature is entitled, so there is no upgrade surface.
 *
 * The component renders its children (or nothing) and never an upgrade
 * notice, whatever decision it is given. Call sites that gated content on
 * entitlement render that content directly instead.
 */
export function Paywall(props: PaywallProps) {
  return props.children ?? null
}
