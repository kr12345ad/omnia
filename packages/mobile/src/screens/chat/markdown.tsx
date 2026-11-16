import { createMemo, type JSX } from "solid-js"
import { CopyButton } from "./copy"

export function Markdown(props: { text: string }) {
  const blocks = createMemo(() => renderBlocks(props.text))
  return <div class="chat-markdown">{blocks()}</div>
}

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
