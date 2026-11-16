import { createMemo, For, Index, Show } from "solid-js"
import type { FilePart, ToolPart } from "@opencode-ai/sdk/v2/client"
import { Icon } from "../../components/icons"
import type { ChatMessage } from "../../api"
import { CopyButton } from "./copy"
import { Markdown } from "./markdown"
import { ToolGroup } from "./tool-group"

type Segment =
  | { kind: "text"; id: string; text: string }
  | { kind: "tools"; id: string; tools: ToolPart[] }
  | { kind: "files"; id: string; files: FilePart[] }

export function MessageView(props: { message: ChatMessage; onAction?: (message: string) => void }) {
  const text = createMemo(() =>
    props.message.parts
      .flatMap((part) => (part.type === "text" && !part.ignored && !part.synthetic ? [part.text] : []))
      .join("\n\n")
      .trim(),
  )

  const streaming = createMemo(() => {
    const info = props.message.info
    return info.role === "assistant" && typeof info.time.completed !== "number"
  })

  const files = createMemo(() => props.message.parts.flatMap((part) => (part.type === "file" ? [part] : [])))

  const segments = createMemo(() => {
    const result: Segment[] = []
    for (const part of props.message.parts) {
      if (part.type === "text") {
        if (!part.text.trim() || part.ignored || part.synthetic) continue
        const last = result[result.length - 1]
        if (last?.kind === "text") {
          last.text += (last.text ? "\n\n" : "") + part.text
          continue
        }
        result.push({ kind: "text", id: part.id, text: part.text })
        continue
      }
      if (part.type === "file") {
        const last = result[result.length - 1]
        if (last?.kind === "files") {
          last.files.push(part)
          continue
        }
        result.push({ kind: "files", id: part.id, files: [part] })
        continue
      }
      if (part.type !== "tool") continue
      const last = result[result.length - 1]
      if (last?.kind === "tools") {
        last.tools.push(part)
        continue
      }
      result.push({ kind: "tools", id: part.id, tools: [part] })
    }
    return result
  })

  if (props.message.info.role === "user") {
    return (
      <Show when={text() || files().length > 0}>
        <div class="m-row-user">
          <div class="m-bubble chat-user-bubble">
            <Show when={files().length > 0}>
              <FileGroup files={files()} />
            </Show>
            <Show when={text()}>
              <span class="chat-user-text">{text()}</span>
            </Show>
          </div>
        </div>
      </Show>
    )
  }

  return (
    <Show when={segments().length > 0}>
      <div class="m-assistant">
        <Index each={segments()}>
          {(segment) => <SegmentView segment={segment()} streaming={streaming()} onAction={props.onAction} />}
        </Index>
        <Show when={text()}>
          <div class="m-message-actions">
            <CopyButton text={text()} label="Copy message" icon />
          </div>
        </Show>
      </div>
    </Show>
  )
}

function SegmentView(props: {
  segment: Segment
  streaming: boolean
  onAction?: (message: string) => void
}) {
  const text = () => (props.segment.kind === "text" ? props.segment.text : "")
  const tools = () => (props.segment.kind === "tools" ? props.segment.tools : [])
  const files = () => (props.segment.kind === "files" ? props.segment.files : [])

  return (
    <Show
      when={props.segment.kind === "text"}
      fallback={
        <Show when={props.segment.kind === "tools"} fallback={<FileGroup files={files()} />}>
          <ToolGroup tools={tools()} />
        </Show>
      }
    >
      <Markdown text={text()} streaming={props.streaming} onAction={props.onAction} />
    </Show>
  )
}

function FileGroup(props: { files: FilePart[] }) {
  return (
    <div class="chat-files">
      <For each={props.files}>{(file) => <FileChip file={file} />}</For>
    </div>
  )
}

function FileChip(props: { file: FilePart }) {
  const label = () => fileLabel(props.file)
  const meta = () => props.file.mime || "Attachment"
  const href = () => (/^https?:\/\//i.test(props.file.url) ? props.file.url : undefined)
  const thumbnail = () => imageSource(props.file)

  const content = () => (
    <>
      <Show
        when={thumbnail()}
        fallback={
          <span class="chat-file-icon">
            <Icon name="file" size={15} />
          </span>
        }
      >
        {(source) => <img class="chat-file-thumb" src={source()} alt="" loading="lazy" />}
      </Show>
      <span class="chat-file-body">
        <span class="chat-file-name">{label()}</span>
        <span class="chat-file-meta">{meta()}</span>
      </span>
    </>
  )

  return (
    <Show when={href()} fallback={<div class="chat-file">{content()}</div>}>
      {(url) => (
        <a class="chat-file" href={url()} target="_blank" rel="noreferrer" title={`Open ${label()}`}>
          {content()}
        </a>
      )}
    </Show>
  )
}

/**
 * Only raster data URLs and remote images become thumbnails. An SVG data URL is
 * left as a file chip: it is still a document, and the main document never gets
 * markup from a transcript.
 */
function imageSource(file: FilePart) {
  if (!file.mime.startsWith("image/")) return undefined
  if (/^https?:\/\//i.test(file.url)) return file.url
  if (/^data:image\/(?:png|jpe?g|gif|webp|avif|bmp);base64,/i.test(file.url)) return file.url
  return undefined
}

function fileLabel(file: FilePart) {
  if (file.filename) return file.filename
  if (file.source?.type === "file") return file.source.path
  if (file.source?.type === "symbol") return file.source.name
  if (file.source?.type === "resource") return file.source.uri
  return file.mime.startsWith("image/") ? "Image" : "File"
}
