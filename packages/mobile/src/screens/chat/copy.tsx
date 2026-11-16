import { createSignal, onCleanup, Show } from "solid-js"
import { Icon } from "../../components/icons"
import { friendlyError } from "./errors"

export function CopyButton(props: { text: string; label?: string; icon?: boolean }) {
  const [copied, setCopied] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  const [failure, setFailure] = createSignal<string>()
  let timer: ReturnType<typeof setTimeout> | undefined

  onCleanup(() => clearTimeout(timer))

  const reset = () => {
    clearTimeout(timer)
    timer = undefined
  }

  const fail = (message: string) => {
    setCopied(false)
    setFailure(message)
    setFailed(true)
    reset()
    timer = setTimeout(() => setFailed(false), 2200)
  }

  const copy = () => {
    const clipboard = navigator.clipboard
    if (!clipboard) {
      fail("Copy is not available.")
      return
    }
    clipboard
      .writeText(props.text)
      .then(() => {
        setFailed(false)
        setCopied(true)
        reset()
        timer = setTimeout(() => setCopied(false), 1400)
      })
      .catch((cause) => fail(friendlyError(cause)))
  }

  const label = () => (failed() ? "Copy failed" : copied() ? "Copied" : (props.label ?? "Copy"))
  const description = () => (failed() ? (failure() ?? "Copy failed") : label())

  return (
    <button
      type="button"
      class={props.icon ? "chat-copy-icon m-message-action" : "chat-copy-text"}
      data-copied={copied() ? "true" : undefined}
      data-failed={failed() ? "true" : undefined}
      aria-label={description()}
      aria-live="polite"
      title={description()}
      onClick={copy}
    >
      <Show when={props.icon} fallback={label()}>
        <Icon name={failed() ? "alert" : copied() ? "check" : "copy"} size={20} />
      </Show>
    </button>
  )
}
