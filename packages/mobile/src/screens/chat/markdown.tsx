import { OpenUIRender, splitOpenUISegments } from "@opencode-ai/session-ui/openui"
import { createMemo, ErrorBoundary, Index, Show, type JSX } from "solid-js"
import { CopyButton } from "./copy"

export function Markdown(props: {
  text: string
  streaming?: boolean
  onAction?: (message: string) => void
}) {
  injectOpenUIStyles()

  const segments = createMemo(() => splitOpenUISegments(props.text, props.streaming))

  return (
    <div class="chat-markdown">
      <Index each={segments()}>
        {(segment) => {
          const value = segment()
          if (value.kind === "markdown") return renderBlocks(value.text)
          return (
            <ErrorBoundary fallback={<CodeBlock code={value.code} language="openui-lang" />}>
              <OpenUIRender
                code={value.code}
                streaming={value.streaming}
                onAction={props.onAction}
                class="chat-openui"
              />
            </ErrorBoundary>
          )
        }}
      </Index>
    </div>
  )
}

let openUIStylesInjected = false

/**
 * The generated-UI renderer is shared with the desktop and is written against
 * the v2 token/utility vocabulary. The phone has its own tokens and no Tailwind
 * runtime, so bridge the two once here: the frame palette reads these root
 * variables, and the utility shim keeps generated cards inside the transcript
 * column instead of relying on classes the phone build never emits.
 */
function injectOpenUIStyles() {
  if (openUIStylesInjected || typeof document === "undefined") return
  openUIStylesInjected = true
  const style = document.createElement("style")
  style.dataset.mobileOpenui = "true"
  style.textContent = openuiCss
  document.head.appendChild(style)
}

const openuiCss = `
:root {
  --v2-background-bg-base: var(--m-bg);
  --v2-background-bg-deep: var(--m-bg-elevated);
  --v2-background-bg-layer-01: var(--m-bg-elevated);
  --v2-background-bg-layer-02: var(--m-bg);
  --v2-background-bg-contrast: var(--m-accent);
  --v2-background-bg-button-neutral: var(--m-bg-elevated);
  --v2-text-text-base: var(--m-text);
  --v2-text-text-muted: var(--m-text-secondary);
  --v2-text-text-faint: var(--m-muted);
  --v2-text-text-accent: var(--m-link);
  --v2-text-text-contrast: var(--m-accent-text);
  --v2-border-border-muted: var(--m-border);
  --v2-border-border-base: var(--m-border-strong);
  --v2-border-border-strong: var(--m-border-strong);
  --v2-border-border-focus: var(--m-link);
  --v2-icon-icon-base: var(--m-text);
  --v2-icon-icon-muted: var(--m-muted);
  --v2-state-fg-success: var(--m-success);
  --v2-state-fg-warning: #b45309;
  --v2-state-fg-danger: var(--m-danger);
  --v2-state-fg-info: var(--m-link);
  --v2-state-bg-danger: color-mix(in srgb, var(--m-danger) 12%, transparent);
  --v2-state-border-danger: color-mix(in srgb, var(--m-danger) 40%, transparent);
  --v2-overlay-simple-overlay-hover: var(--m-bg-press);
  --v2-overlay-simple-overlay-pressed: var(--m-border-strong);
  --v2-overlay-simple-overlay-contrast-hover: rgba(255, 255, 255, 0.12);
  --v2-overlay-simple-overlay-contrast-pressed: rgba(0, 0, 0, 0.16);
  --v2-alpha-light-20: rgba(255, 255, 255, 0.2);
  --v2-alpha-light-0: rgba(255, 255, 255, 0);
  --v2-elevation-raised: var(--m-shadow);
  --v2-elevation-button-contrast: 0 1px 2px rgba(0, 0, 0, 0.16);
  --v2-elevation-button-neutral: 0 1px 2px rgba(0, 0, 0, 0.08);
}

.chat-openui {
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  color: var(--m-text);
  font-size: 15px;
  line-height: 1.5;
}

.chat-openui *,
.chat-openui *::before,
.chat-openui *::after {
  box-sizing: border-box;
}

.chat-openui button {
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
}

.chat-openui input,
.chat-openui textarea,
.chat-openui select {
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
}

.chat-openui .flex { display: flex; }
.chat-openui .inline-flex { display: inline-flex; }
.chat-openui .grid { display: grid; }
.chat-openui .block { display: block; }
.chat-openui .hidden { display: none; }
.chat-openui .relative { position: relative; }
.chat-openui .absolute { position: absolute; }
.chat-openui .flex-col { flex-direction: column; }
.chat-openui .flex-wrap { flex-wrap: wrap; }
.chat-openui .flex-1 { flex: 1 1 0%; }
.chat-openui .shrink-0 { flex-shrink: 0; }
.chat-openui .items-center { align-items: center; }
.chat-openui .items-start { align-items: flex-start; }
.chat-openui .items-baseline { align-items: baseline; }
.chat-openui .justify-between { justify-content: space-between; }
.chat-openui .justify-center { justify-content: center; }
.chat-openui .self-start { align-self: flex-start; }
.chat-openui .min-w-0 { min-width: 0; }
.chat-openui .min-w-6 { min-width: 24px; }
.chat-openui .w-full { width: 100%; }
.chat-openui .w-px { width: 1px; }
.chat-openui .max-w-full { max-width: 100%; }
.chat-openui .max-h-\\[320px\\] { max-height: 320px; overflow-y: auto; }
.chat-openui [class*="max-w-[320px]"] { max-width: 320px; }
.chat-openui .h-1\\.5 { height: 6px; }
.chat-openui .h-7 { height: 28px; }
.chat-openui .h-8 { height: 32px; }
.chat-openui .self-stretch { align-self: stretch; }
.chat-openui .overflow-hidden { overflow: hidden; }
.chat-openui .break-words { overflow-wrap: anywhere; }
.chat-openui .whitespace-pre-wrap { white-space: pre-wrap; }
.chat-openui .text-center { text-align: center; }
.chat-openui .text-right { text-align: right; }
.chat-openui .appearance-none { appearance: none; }
.chat-openui [class*="accent-["] { accent-color: var(--v2-text-text-accent); }
.chat-openui [class*="shadow-[0_0_0_0.5px"] { box-shadow: 0 0 0 0.5px var(--v2-border-border-base); }
.chat-openui .gap-0\\.5 { gap: 2px; }
.chat-openui .gap-1 { gap: 4px; }
.chat-openui .gap-1\\.5 { gap: 6px; }
.chat-openui .gap-2 { gap: 8px; }
.chat-openui .gap-3 { gap: 12px; }
.chat-openui .gap-4 { gap: 16px; }
.chat-openui .gap-x-4 { column-gap: 16px; }
.chat-openui .gap-y-1 { row-gap: 4px; }
.chat-openui .p-3 { padding: 12px; }
.chat-openui .p-4 { padding: 16px; }
.chat-openui .px-3 { padding-left: 12px; padding-right: 12px; }
.chat-openui .px-4 { padding-left: 16px; padding-right: 16px; }
.chat-openui .py-2 { padding-top: 8px; padding-bottom: 8px; }
.chat-openui .py-2\\.5 { padding-top: 10px; padding-bottom: 10px; }
.chat-openui .py-3 { padding-top: 12px; padding-bottom: 12px; }
.chat-openui .my-1 { margin-top: 4px; margin-bottom: 4px; }
.chat-openui .my-2 { margin-top: 8px; margin-bottom: 8px; }
.chat-openui .mt-0\\.5 { margin-top: 2px; }
.chat-openui .size-2 { width: 8px; height: 8px; }
.chat-openui .size-3 { width: 12px; height: 12px; }
.chat-openui .size-4 { width: 16px; height: 16px; }
.chat-openui .size-5 { width: 20px; height: 20px; }
.chat-openui .size-6 { width: 24px; height: 24px; }
.chat-openui .size-8 { width: 32px; height: 32px; }
.chat-openui .rounded-md { border-radius: 6px; }
.chat-openui .rounded-lg { border-radius: 8px; }
.chat-openui .rounded-xl { border-radius: 12px; }
.chat-openui .rounded-full { border-radius: 999px; }
.chat-openui .border { border: 1px solid var(--m-border); }
.chat-openui .border-0 { border: 0; }
.chat-openui .border-t { border-top: 1px solid var(--m-border); }
.chat-openui .border-b { border-bottom: 1px solid var(--m-border); }
.chat-openui .border-l { border-left: 1px solid var(--m-border); }
.chat-openui .border-collapse { border-collapse: collapse; }
.chat-openui .bg-transparent { background: transparent; }
.chat-openui .bg-current { background: currentColor; }
.chat-openui .bg-v2-background-bg-base { background: var(--v2-background-bg-base); }
.chat-openui .bg-v2-background-bg-layer-01 { background: var(--v2-background-bg-layer-01); }
.chat-openui .bg-v2-background-bg-layer-02 { background: var(--v2-background-bg-layer-02); }
.chat-openui .bg-v2-state-bg-danger { background: var(--v2-state-bg-danger); }
.chat-openui .border-v2-border-border-muted { border-color: var(--v2-border-border-muted); }
.chat-openui .border-v2-border-border-strong { border-color: var(--v2-border-border-base); }
.chat-openui .border-v2-state-border-danger { border-color: var(--v2-state-border-danger); }
.chat-openui .text-v2-text-text-base { color: var(--v2-text-text-base); }
.chat-openui .text-v2-text-text-muted { color: var(--v2-text-text-muted); }
.chat-openui .text-v2-text-text-faint { color: var(--v2-text-text-faint); }
.chat-openui .text-v2-text-text-accent { color: var(--v2-text-text-accent); }
.chat-openui .text-v2-icon-icon-base { color: var(--v2-icon-icon-base); }
.chat-openui .text-v2-icon-icon-muted { color: var(--v2-icon-icon-muted); }
.chat-openui .text-v2-state-fg-success { color: var(--v2-state-fg-success); }
.chat-openui .text-v2-state-fg-danger { color: var(--v2-state-fg-danger); }
.chat-openui .text-current { color: currentColor; }
.chat-openui .text-11-medium { font-size: 11px; font-weight: 500; line-height: 1.45; }
.chat-openui .text-12-regular { font-size: 12px; font-weight: 400; line-height: 1.45; }
.chat-openui .text-12-medium { font-size: 12px; font-weight: 500; line-height: 1.45; }
.chat-openui .text-13-regular { font-size: 13px; font-weight: 400; line-height: 1.45; }
.chat-openui .text-13-medium { font-size: 13px; font-weight: 500; line-height: 1.45; }
.chat-openui .text-14-regular { font-size: 14px; font-weight: 400; line-height: 1.45; }
.chat-openui .text-14-medium { font-size: 14px; font-weight: 500; line-height: 1.45; }
.chat-openui .text-16-regular { font-size: 16px; font-weight: 400; line-height: 1.45; }
.chat-openui .text-16-medium { font-size: 16px; font-weight: 500; line-height: 1.45; }
.chat-openui .truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chat-openui .tabular-nums { font-variant-numeric: tabular-nums; }
.chat-openui .object-contain { object-fit: contain; }
.chat-openui .object-cover { object-fit: cover; }
.chat-openui .overflow-x-auto { overflow-x: auto; }
.chat-openui .pointer-events-none { pointer-events: none; }
.chat-openui .cursor-pointer { cursor: pointer; }
.chat-openui .top-1\\/2 { top: 50%; }
.chat-openui .right-3 { right: 12px; }
.chat-openui .-translate-y-1\\/2 { transform: translateY(-50%); }
.chat-openui .ring-1 { box-shadow: 0 0 0 1px var(--v2-border-border-base); }
.chat-openui .first\\:border-t-0:first-child { border-top: 0; }
.chat-openui .last\\:border-b-0:last-child { border-bottom: 0; }
.chat-openui .hover\\:bg-v2-overlay-simple-overlay-hover:hover { background: var(--v2-overlay-simple-overlay-hover); }
.chat-openui .hover\\:text-v2-text-text-base:hover { color: var(--v2-text-text-base); }
.chat-openui .transition-colors { transition: color 0.14s ease, background 0.14s ease, border-color 0.14s ease; }
.chat-openui [class*="grid-cols-["] { grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); }

.chat-openui [data-component^="openui-"] {
  max-width: 100%;
  min-width: 0;
}

.chat-openui [data-component="openui-card"],
.chat-openui [data-component="openui-stack"] > [data-component="openui-card"] {
  border: 1px solid var(--m-border);
  border-radius: 12px;
  background: var(--m-bg-elevated);
}

.chat-openui [data-component="openui-js-card"],
.chat-openui [data-component="openui-html"] {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  margin: 12px 0;
  overflow: hidden;
  border: 1px solid var(--m-border);
  border-radius: 12px;
  background: var(--m-bg-elevated);
}

.chat-openui [data-slot="openui-js-card-title"],
.chat-openui [data-slot="openui-html-title"] {
  display: flex;
  align-items: center;
  min-height: 32px;
  padding: 0 12px;
  overflow: hidden;
  border-bottom: 1px solid var(--m-border);
  color: var(--m-text-secondary);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.chat-openui [data-slot="openui-js-card-pointer-gate"],
.chat-openui [data-slot="openui-html-pointer-gate"] {
  position: relative;
  width: 100%;
  min-width: 0;
}

.chat-openui [data-slot="openui-js-card-frame"],
.chat-openui [data-slot="openui-html-frame"] {
  display: block;
  width: 100%;
  max-width: 100%;
  border: 0;
  background: transparent;
}

.chat-openui [data-slot="openui-js-card-loading"] {
  display: flex;
  align-items: center;
  justify-content: center;
}

.chat-openui [data-slot="openui-js-card-error"] {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 8px;
  padding: 10px 12px;
  border: 1px solid var(--v2-state-border-danger);
  border-radius: 12px;
  background: var(--v2-state-bg-danger);
}

.chat-openui table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

.chat-openui th,
.chat-openui td {
  padding: 8px 10px;
  border-bottom: 1px solid var(--m-border);
  text-align: left;
  vertical-align: top;
}

.chat-openui th {
  color: var(--m-text-secondary);
  font-weight: 500;
}

.chat-openui img {
  max-width: 100%;
}

.chat-openui [data-component="openui-fallback"] {
  margin: 8px 0;
  padding: 12px;
  overflow-x: auto;
  border: 1px solid var(--m-border);
  border-radius: 12px;
  background: var(--m-bg-elevated);
  color: var(--m-text-secondary);
  font-family: var(--m-mono);
  font-size: 12px;
}
`

function renderBlocks(source: string): JSX.Element[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n")
  const blocks: JSX.Element[] = []
  let index = 0

  while (index < lines.length) {
    const line = lines[index]
    if (!line.trim()) {
      index++
      continue
    }

    const fence = /^\s*(```|~~~)\s*([^\s`]*)/.exec(line)
    if (fence) {
      const marker = fence[1]
      const language = fence[2]
      const closeFence = new RegExp(`^\\s*${marker}\\s*$`)
      const code: string[] = []
      index++
      while (index < lines.length && !closeFence.test(lines[index])) {
        code.push(lines[index])
        index++
      }
      if (index < lines.length) index++
      blocks.push(<CodeBlock code={code.join("\n")} language={language} />)
      continue
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) {
      const content = renderInline(heading[2])
      const level = Math.min(heading[1].length, 3)
      if (level === 1) blocks.push(<h1>{content}</h1>)
      else if (level === 2) blocks.push(<h2>{content}</h2>)
      else blocks.push(<h3>{content}</h3>)
      index++
      continue
    }

    if (/^\s*(?:---|\*\*\*|___)\s*$/.test(line)) {
      blocks.push(<hr class="chat-hr" />)
      index++
      continue
    }

    if (/^\s*>/.test(line)) {
      const quote: string[] = []
      while (index < lines.length && /^\s*>/.test(lines[index])) {
        quote.push(lines[index].replace(/^\s*>\s?/, ""))
        index++
      }
      blocks.push(<blockquote>{renderInline(quote.join("\n"))}</blockquote>)
      continue
    }

    if (/^(\s*)[-*+]\s+/.test(line)) {
      const items: { depth: number; text: string }[] = []
      while (index < lines.length) {
        const item = /^(\s*)[-*+]\s+(.*)$/.exec(lines[index])
        if (!item) break
        const indent = item[1].replace(/\t/g, "  ").length
        items.push({ depth: Math.min(4, Math.floor(indent / 2)), text: item[2] })
        index++
      }
      blocks.push(
        <ul>
          {items.map((item) => (
            <li style={{ "padding-left": `${item.depth * 12}px` }}>{renderInline(item.text)}</li>
          ))}
        </ul>,
      )
      continue
    }

    const ordered = /^(\s*)(\d+)[.)]\s+(.*)$/.exec(line)
    if (ordered) {
      const items: { depth: number; text: string }[] = []
      const start = Number(ordered[2])
      while (index < lines.length) {
        const item = /^(\s*)(\d+)[.)]\s+(.*)$/.exec(lines[index])
        if (!item) break
        const indent = item[1].replace(/\t/g, "  ").length
        items.push({ depth: Math.min(4, Math.floor(indent / 2)), text: item[3] })
        index++
      }
      blocks.push(
        <ol start={start}>
          {items.map((item) => (
            <li style={{ "padding-left": `${item.depth * 12}px` }}>{renderInline(item.text)}</li>
          ))}
        </ol>,
      )
      continue
    }

    if (line.includes("|") && isTableHeader(line, lines[index + 1])) {
      const header = splitTableRow(line)
      index += 2
      const rows: string[][] = []
      while (index < lines.length) {
        const next = lines[index]
        if (!next.trim() || !next.includes("|") || isBlockStart(next)) break
        rows.push(splitTableRow(next))
        index++
      }
      const width = Math.max(header.length, ...rows.map((row) => row.length))
      const pad = (row: string[]) => [...row, ...Array(Math.max(0, width - row.length)).fill("")]
      blocks.push(
        <div class="chat-table-wrap">
          <table>
            <thead>
              <tr>
                {pad(header).map((cell) => (
                  <th>{renderInline(cell)}</th>
                ))}
              </tr>
            </thead>
            <Show when={rows.length > 0}>
              <tbody>
                {rows.map((row) => (
                  <tr>
                    {pad(row).map((cell) => (
                      <td>{renderInline(cell)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </Show>
          </table>
        </div>,
      )
      continue
    }

    const paragraph: string[] = []
    while (index < lines.length) {
      const next = lines[index]
      if (!next.trim() || isBlockStart(next)) break
      paragraph.push(next)
      index++
    }
    blocks.push(<p>{renderInline(paragraph.join("\n"))}</p>)
  }

  return blocks
}

function isBlockStart(line: string) {
  return (
    /^\s*(```|~~~)/.test(line) ||
    /^(#{1,6})\s+/.test(line) ||
    /^\s*>/.test(line) ||
    /^(\s*)[-*+]\s+/.test(line) ||
    /^(\s*)\d+[.)]\s+/.test(line) ||
    /^\s*(?:---|\*\*\*|___)\s*$/.test(line)
  )
}

function isTableHeader(line: string, next?: string) {
  if (!next || !line.includes("|")) return false
  if (!/^\s*\|?[\s:|\-]+(?:\|[\s:|\-]+)+\|?\s*$/.test(next)) return false
  return /-{2,}|:{1,}-|-{1,}:?/.test(next)
}

function splitTableRow(line: string) {
  const trimmed = line.trim()
  const inner = trimmed.startsWith("|") && trimmed.endsWith("|") ? trimmed.slice(1, -1) : trimmed
  return inner.split("|").map((cell) => cell.trim())
}

function CodeBlock(props: { code: string; language?: string }) {
  return (
    <div class="chat-code">
      <div class="chat-code-head">
        <span class="chat-code-lang">{props.language || "Code"}</span>
        <CopyButton text={props.code} label="Copy" />
      </div>
      <pre>
        <code>{props.code}</code>
      </pre>
    </div>
  )
}

function renderInline(text: string): JSX.Element[] {
  const nodes: JSX.Element[] = []
  let buffer = ""
  let index = 0

  const flush = () => {
    if (!buffer) return
    nodes.push(buffer)
    buffer = ""
  }

  while (index < text.length) {
    const char = text[index]

    if (char === "\\" && index + 1 < text.length && "\\`*_{}[]()#+-.!".includes(text[index + 1])) {
      buffer += text[index + 1]
      index += 2
      continue
    }

    if (char === "`") {
      const run = /^`+/.exec(text.slice(index))?.[0] ?? "`"
      const close = text.indexOf(run, index + run.length)
      if (close !== -1) {
        flush()
        nodes.push(<code>{text.slice(index + run.length, close).replace(/\n/g, " ")}</code>)
        index = close + run.length
        continue
      }
    }

    if (char === "[") {
      const link = readLink(text, index)
      if (link) {
        flush()
        nodes.push(
          <a href={link.url} target="_blank" rel="noreferrer">
            {renderInline(link.label)}
          </a>,
        )
        index = link.end
        continue
      }
    }

    if (char === "*") {
      const run = /^\*{1,3}/.exec(text.slice(index))?.[0] ?? "*"
      const close = text.indexOf(run, index + run.length)
      if (close > index + run.length) {
        const content = text.slice(index + run.length, close)
        if (content.trim() && !/^\s|\s$/.test(content)) {
          flush()
          const inner = renderInline(content)
          if (run.length === 3) nodes.push(<strong><em>{inner}</em></strong>)
          else if (run.length === 2) nodes.push(<strong>{inner}</strong>)
          else nodes.push(<em>{inner}</em>)
          index = close + run.length
          continue
        }
      }
    }

    if (char === "_") {
      const previous = text[index - 1]
      const next = text[index + 1]
      const opens = (!previous || !/[A-Za-z0-9_]/.test(previous)) && !!next && !/\s/.test(next)
      if (opens) {
        const close = text.indexOf("_", index + 1)
        if (close > index + 1) {
          const content = text.slice(index + 1, close)
          const after = text[close + 1]
          if ((!after || !/[A-Za-z0-9_]/.test(after)) && content.trim() && !/^\s|\s$/.test(content)) {
            flush()
            nodes.push(<em>{renderInline(content)}</em>)
            index = close + 1
            continue
          }
        }
      }
    }

    if (char === "h" || char === "H") {
      const url = /^https?:\/\/[^\s<>"'`]+/i.exec(text.slice(index))?.[0]
      if (url) {
        let href = url
        while (/[.,;:!?]$/.test(href)) href = href.slice(0, -1)
        if (href.endsWith(")") && !href.includes("(")) href = href.slice(0, -1)
        if (href.length > "https://".length) {
          flush()
          nodes.push(
            <a href={href} target="_blank" rel="noreferrer">
              {href}
            </a>,
          )
          index += href.length
          continue
        }
      }
    }

    if (char === "\n") {
      flush()
      nodes.push(<br />)
      index++
      continue
    }

    buffer += char
    index++
  }

  flush()
  return nodes
}

function readLink(text: string, start: number): { label: string; url: string; end: number } | undefined {
  const labelEnd = text.indexOf("](", start + 1)
  if (labelEnd < 0) return

  let depth = 0
  for (let index = labelEnd + 2; index < text.length; index++) {
    const char = text[index]
    if (char === "(") {
      depth++
      continue
    }
    if (char !== ")") continue
    if (depth > 0) {
      depth--
      continue
    }

    const label = text.slice(start + 1, labelEnd)
    const raw = text
      .slice(labelEnd + 2, index)
      .trim()
      .replace(/^<|>$/g, "")
    const url = raw.split(/\s+/)[0]
    if (!label || !url) return
    if (!/^(https?:\/\/|mailto:)/i.test(url)) return
    return { label, url, end: index + 1 }
  }
}
