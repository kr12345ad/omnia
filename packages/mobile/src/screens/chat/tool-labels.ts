import type { ToolPart } from "@opencode-ai/sdk/v2/client"
import type { IconName } from "@/components/icons"

export type ToolStatus = ToolPart["state"]["status"]

export type ToolDisplay = {
  title: string
  detail: string
  icon: IconName
}

const TITLE_LIMIT = 56
const DETAIL_LIMIT = 88

export function isToolRunning(status: ToolStatus) {
  return status === "pending" || status === "running"
}

export function toolStatusLabel(status: ToolStatus) {
  switch (status) {
    case "pending":
      return "Pending"
    case "running":
      return "Running"
    case "completed":
      return "Completed"
    case "error":
      return "Failed"
  }
}

export function toolGroupLabel(tools: ToolPart[]) {
  const total = tools.length
  const running = tools.filter((part) => isToolRunning(part.state.status)).length
  const noun = (count: number) => (count === 1 ? "tool" : "tools")
  if (running === 0) return `Used ${total} ${noun(total)}`
  if (running === total) return `Running ${total} ${noun(total)}`
  return `Running ${running} of ${total} ${noun(total)}`
}

export function toolDisplay(part: ToolPart): ToolDisplay {
  const input = part.state.input ?? {}
  const tool = part.tool.toLowerCase()
  const path = toolPath(input)

  switch (tool) {
    case "read": {
      const file = path ?? "file"
      return { title: `Read ${displayPath(file)}`, detail: baseName(file), icon: "file" }
    }
    case "list":
    case "ls": {
      const directory = path && path !== "." ? path : undefined
      return {
        title: directory ? `List ${displayPath(directory)}` : "List files",
        detail: directory ? baseName(directory) : "Current directory",
        icon: "folder",
      }
    }
    case "glob": {
      const pattern = firstText(input, ["pattern"])
      return {
        title: pattern && pattern !== "*" ? `Find files ${clip(pattern, TITLE_LIMIT)}` : "Find files",
        detail: path ? displayPath(path) : "All files",
        icon: "search",
      }
    }
    case "grep": {
      const pattern = firstText(input, ["pattern"])
      const include = firstText(input, ["include"])
      return {
        title: pattern ? `Search ${clip(pattern, TITLE_LIMIT)}` : "Search files",
        detail: include ? `in ${clip(include, DETAIL_LIMIT)}` : path ? displayPath(path) : "All files",
        icon: "search",
      }
    }
    case "webfetch":
    case "web_fetch": {
      const url = firstText(input, ["url"]) ?? ""
      return {
        title: url ? `Fetch ${clip(url, TITLE_LIMIT)}` : "Fetch URL",
        detail: hostOf(url) ?? "Web page",
        icon: "globe",
      }
    }
    case "websearch":
    case "web_search": {
      const query = firstText(input, ["query"])
      return {
        title: query ? `Search ${clip(query, TITLE_LIMIT)}` : "Search the web",
        detail: "Web",
        icon: "globe",
      }
    }
    case "edit": {
      const file = path ?? "file"
      return { title: `Edit ${displayPath(file)}`, detail: baseName(file), icon: "pencil" }
    }
    case "write": {
      const file = path ?? "file"
      return { title: `Write ${displayPath(file)}`, detail: baseName(file), icon: "file" }
    }
    case "apply_patch":
    case "apply-patch":
    case "patch": {
      const files = patchFileCount(part)
      const noun = files === 1 ? "file" : "files"
      return {
        title: path ? `Patch ${displayPath(path)}` : files ? `Patch ${files} ${noun}` : "Patch files",
        detail: files ? `${files} ${noun}` : path ? baseName(path) : "Patch",
        icon: "pencil",
      }
    }
    case "bash":
    case "shell": {
      const command = firstText(input, ["command"]) ?? stateTitle(part)
      const description = firstText(input, ["description"])
      const workdir = firstText(input, ["workdir", "cwd"])
      return {
        title: command ? `Run ${clip(command, TITLE_LIMIT)}` : "Run command",
        detail: description ? clip(description, DETAIL_LIMIT) : workdir ? displayPath(workdir) : "Command",
        icon: "terminal",
      }
    }
    case "task": {
      const description = firstText(input, ["description"])
      const subagent = firstText(input, ["subagent_type", "subagentType", "agent"])
      return {
        title: "Run subagent",
        detail: description ? clip(description, DETAIL_LIMIT) : subagent ? `Subagent ${subagent}` : "Subagent",
        icon: "user",
      }
    }
    case "todo":
    case "todowrite":
    case "todo_write": {
      const todos = input.todos
      const counts = Array.isArray(todos)
        ? {
            total: todos.length,
            done: todos.filter((todo) => asRecord(todo)?.status === "completed").length,
          }
        : undefined
      return {
        title: "Update todos",
        detail: counts && counts.total > 0 ? `${counts.done} of ${counts.total} done` : "Todo list",
        icon: "checkCircle",
      }
    }
    case "question": {
      const questions = input.questions
      const first = Array.isArray(questions) ? asRecord(questions[0]) : undefined
      const prompt = first ? (asText(first.question) ?? asText(first.header)) : undefined
      return {
        title: "Ask a question",
        detail: prompt
          ? clip(prompt, DETAIL_LIMIT)
          : Array.isArray(questions) && questions.length > 1
            ? `${questions.length} questions`
            : "Question",
        icon: "info",
      }
    }
    case "skill": {
      const name = firstText(input, ["name"])
      return {
        title: name ? `Use ${clip(name, TITLE_LIMIT)}` : "Use skill",
        detail: "Skill",
        icon: "sparkle",
      }
    }
    default: {
      const title = stateTitle(part)
      return {
        title: title ? clip(title, TITLE_LIMIT) : humanizeTool(part.tool),
        detail: title ? humanizeTool(part.tool) : "Tool",
        icon: "tools",
      }
    }
  }
}

export function toolPreview(part: ToolPart) {
  return clip(toolResultText(part), DETAIL_LIMIT)
}

export function toolInputText(part: ToolPart) {
  const input = part.state.input ?? {}
  if (Object.keys(input).length === 0) return ""
  return JSON.stringify(input, null, 2) ?? ""
}

export function toolResultText(part: ToolPart) {
  if (part.state.status === "completed") return textValue(part.state.output)
  if (part.state.status === "error") return textValue(part.state.error)
  return ""
}

export function humanizeTool(name: string) {
  const words = name
    .replace(/[_-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  return words.map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()).join(" ") || "Tool"
}

function stateTitle(part: ToolPart) {
  if (part.state.status === "running" || part.state.status === "completed") return asText(part.state.title)
}

function patchFileCount(part: ToolPart) {
  const metadata = part.state.status === "pending" ? undefined : part.state.metadata
  const files = metadata?.files
  if (Array.isArray(files)) return files.length
  const patch = asText(part.state.input.patchText) ?? asText(part.state.input.patch)
  if (!patch) return undefined
  const matches = patch.match(/^\*\*\* (?:Add|Update|Delete) File: /gm)
  return matches?.length || undefined
}

function toolPath(input: Record<string, unknown>) {
  return firstText(input, ["filePath", "filepath", "path", "directory", "dir", "file", "filename"])
}

function firstText(input: Record<string, unknown>, keys: string[]) {
  return keys.map((key) => asText(input[key])).find((value): value is string => !!value)
}

function asText(value: unknown) {
  if (typeof value === "string") {
    const trimmed = value.trim()
    return trimmed.length > 0 ? trimmed : undefined
  }
  if (typeof value === "number") return String(value)
  return undefined
}

function textValue(value: unknown) {
  return typeof value === "string" ? value : ""
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function baseName(path: string) {
  return path.split(/[\\/]+/).filter(Boolean).at(-1) ?? path
}

function displayPath(path: string) {
  const segments = path.split(/[\\/]+/).filter(Boolean)
  if (path.length <= 46) return path
  if (segments.length <= 2) return `…${path.slice(-44)}`
  return `…/${segments.slice(-2).join("/")}`
}

function hostOf(url: string) {
  const match = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#]+@)?([^/?#]+)/i.exec(url)
  return match?.[1]
}

function clip(value: string, max: number) {
  const start = value.search(/\S/)
  if (start < 0) return ""
  const line = value.slice(start, start + 600).replace(/\s+/g, " ").trim()
  if (line.length <= max) return line
  return `${line.slice(0, max - 1).trimEnd()}…`
}
