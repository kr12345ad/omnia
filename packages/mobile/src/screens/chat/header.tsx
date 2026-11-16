import { Icon } from "../../components/icons"
import { IconButton } from "../../components/ui"

export function ChatHeader(props: {
  title: string
  scrolled: boolean
  onMenu: () => void
  onModels: () => void
  onNewSession: () => void
}) {
  return (
    <header class="m-header chat-header" data-scrolled={props.scrolled ? "true" : undefined}>
      <IconButton icon="menu" label="Sessions" onClick={props.onMenu} />
      <div class="m-header-center">
        <button
          type="button"
          class="m-title-button"
          aria-label={`${props.title}. Change model`}
          onClick={props.onModels}
        >
          <span class="m-title">{props.title}</span>
          <span class="chat-title-chevron">
            <Icon name="chevronDown" size={15} />
          </span>
        </button>
      </div>
      <IconButton icon="compose" label="New session" onClick={props.onNewSession} />
    </header>
  )
}
