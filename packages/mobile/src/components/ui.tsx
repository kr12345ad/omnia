import { createEffect, For, onCleanup, Show, type JSX } from "solid-js"
import { Portal } from "solid-js/web"
import { Icon, type IconName } from "./icons"

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'

function focusable(root: HTMLElement) {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((element) => element.getClientRects().length > 0)
}

export function IconButton(props: {
  icon: IconName
  label: string
  onClick?: () => void
  variant?: "plain" | "filled"
  disabled?: boolean
  size?: number
}) {
  return (
    <button
      type="button"
      class="m-icon-button"
      data-variant={props.variant ?? "plain"}
      aria-label={props.label}
      title={props.label}
      disabled={props.disabled}
      onClick={() => props.onClick?.()}
    >
      <Icon name={props.icon} size={props.size ?? 24} />
    </button>
  )
}

export function Button(props: {
  children: JSX.Element
  onClick?: () => void
  variant?: "primary" | "secondary"
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      class={props.variant === "secondary" ? "m-secondary" : "m-primary"}
      disabled={props.disabled}
      onClick={() => props.onClick?.()}
    >
      {props.children}
    </button>
  )
}

export function Section(props: { title: string; children: JSX.Element }) {
  return (
    <section>
      <div class="m-section">{props.title}</div>
      <div class="m-list">{props.children}</div>
    </section>
  )
}

export function Row(props: {
  icon?: IconName
  label: string
  value?: string
  onClick?: () => void
  danger?: boolean
  chevron?: boolean
  trailing?: JSX.Element
  sublabel?: string
}) {
  const clickable = () => !!props.onClick
  return (
    <div
      class="m-row"
      role={clickable() ? "button" : undefined}
      tabIndex={clickable() ? 0 : undefined}
      data-clickable={clickable() ? "true" : undefined}
      data-icon={props.icon ? "true" : undefined}
      data-danger={props.danger ? "true" : undefined}
      onClick={() => props.onClick?.()}
      onKeyDown={(event) => {
        if (!clickable()) return
        if (event.target !== event.currentTarget) return
        if (event.key !== "Enter" && event.key !== " ") return
        event.preventDefault()
        props.onClick?.()
      }}
    >
      <Show when={props.icon}>
        {(icon) => (
          <span class="m-row-icon">
            <Icon name={icon()} size={18} />
          </span>
        )}
      </Show>
      <span class="m-row-label">
        <span style={{ display: "block" }}>{props.label}</span>
        <Show when={props.sublabel}>
          <span class="m-row-sublabel m-small">{props.sublabel}</span>
        </Show>
      </span>
      <Show when={props.value}>
        <span class="m-row-value">{props.value}</span>
      </Show>
      <Show when={props.trailing}>{props.trailing}</Show>
      <Show when={props.chevron && !props.trailing}>
        <span class="m-row-chevron">
          <Icon name="chevronRight" size={18} />
        </span>
      </Show>
    </div>
  )
}

export function Toggle(props: { checked: boolean; onChange: (value: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      class="m-toggle"
      data-on={props.checked ? "true" : "false"}
      role="switch"
      aria-checked={props.checked}
      aria-label={props.label}
      onClick={(event) => {
        event.stopPropagation()
        props.onChange(!props.checked)
      }}
      onKeyDown={(event) => event.stopPropagation()}
    />
  )
}

export function Sheet(props: {
  open: boolean
  title: string
  onClose: () => void
  children: JSX.Element
  action?: JSX.Element
}) {
  let sheet: HTMLDivElement | undefined
  let restore: HTMLElement | null = null

  createEffect(() => {
    if (!props.open) return
    restore = document.activeElement instanceof HTMLElement ? document.activeElement : null
    queueMicrotask(() => {
      if (!props.open || !sheet) return
      const first = sheet.querySelector<HTMLElement>("[autofocus]") ?? focusable(sheet)[0]
      ;(first ?? sheet).focus()
    })
    onCleanup(() => {
      restore?.focus()
      restore = null
    })
  })

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault()
      props.onClose()
      return
    }
    if (event.key !== "Tab" || !sheet) return
    const items = focusable(sheet)
    if (items.length === 0) {
      event.preventDefault()
      sheet.focus()
      return
    }
    const first = items[0]
    const last = items[items.length - 1]
    if (!sheet.contains(document.activeElement)) {
      event.preventDefault()
      first.focus()
      return
    }
    if (document.activeElement === sheet) {
      event.preventDefault()
      ;(event.shiftKey ? last : first).focus()
      return
    }
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
      return
    }
    if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  return (
    <Show when={props.open}>
      <Portal>
        <div class="m-sheet-overlay" role="presentation" onClick={() => props.onClose()}>
          <div
            ref={sheet}
            class="m-sheet"
            role="dialog"
            aria-modal="true"
            aria-label={props.title}
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={onKeyDown}
          >
            <div class="m-sheet-handle" />
            <div class="m-sheet-header">
              <button type="button" class="m-sheet-close" onClick={() => props.onClose()}>
                Cancel
              </button>
              <span class="m-sheet-title">{props.title}</span>
              <span style={{ "min-width": "48px", display: "flex", "justify-content": "flex-end" }}>{props.action}</span>
            </div>
            <div class="m-sheet-body">{props.children}</div>
          </div>
        </div>
      </Portal>
    </Show>
  )
}

// Available shared primitives (no current call sites; screens may adopt them
// instead of inventing local equivalents): List for grouped rows, Empty for
// empty states, IconList for inline icon-plus-label metadata, and
// IconButton variant="filled" for a single high-emphasis action.
export function List(props: { children: JSX.Element }) {
  return <div class="m-list">{props.children}</div>
}

export function Empty(props: { title: string; description?: string; action?: JSX.Element }) {
  return (
    <div class="m-empty">
      <div class="m-empty-title">{props.title}</div>
      <Show when={props.description}>
        <div class="m-empty-description">{props.description}</div>
      </Show>
      <Show when={props.action}>{props.action}</Show>
    </div>
  )
}

export function Spinner(props: { size?: 14 | 16 | 18 }) {
  const size = () => props.size ?? 18
  return (
    <span
      role="status"
      aria-label="Loading"
      style={{
        width: `${size()}px`,
        height: `${size()}px`,
        "border-radius": "999px",
        border: "2px solid var(--m-border-strong)",
        "border-top-color": "var(--m-text)",
        display: "inline-block",
        animation: "m-spin 0.7s linear infinite",
      }}
    />
  )
}

export function IconList(props: { items: { icon: IconName; label: string }[] }) {
  return (
    <div class="m-inline m-icon-list">
      <For each={props.items}>
        {(item) => (
          <span class="m-inline m-small m-muted">
            <Icon name={item.icon} size={15} />
            {item.label}
          </span>
        )}
      </For>
    </div>
  )
}
