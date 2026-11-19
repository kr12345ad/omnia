import { render } from "solid-js/web"
import type { ChatMessage } from "../../src/api"
import { chatCss } from "../../src/screens/chat"
import { MessageView } from "../../src/screens/chat/message"
import "../../src/theme.css"

declare global {
  interface Window {
    __openuiActions: string[]
  }
}

window.__openuiActions = []

const pixel =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII="

const userMessage: ChatMessage = {
  info: {
    id: "msg-user",
    sessionID: "ses-jscard",
    role: "user",
    time: { created: Date.now() },
    agent: "",
    model: { providerID: "", modelID: "" },
  },
  parts: [
    {
      id: "part-user-text",
      sessionID: "ses-jscard",
      messageID: "msg-user",
      type: "text",
      text: "Look at this",
    },
    {
      id: "part-user-image",
      sessionID: "ses-jscard",
      messageID: "msg-user",
      type: "file",
      mime: "image/png",
      filename: "pixel.png",
      url: pixel,
    },
    {
      id: "part-user-file",
      sessionID: "ses-jscard",
      messageID: "msg-user",
      type: "file",
      mime: "text/plain",
      filename: "notes.txt",
      url: "data:text/plain;base64,bm90ZXM=",
    },
  ],
}

// The same fixture shape as the session-ui library test: a JsCard whose code
// runs only after the shared renderer settles the program and hands it an
// iframe. The phone transcript must show the card, not the source fence.
const message: ChatMessage = {
  info: {
    id: "msg-jscard",
    sessionID: "ses-jscard",
    role: "assistant",
    time: { created: Date.now(), completed: Date.now() },
    parentID: "parent",
    modelID: "model",
    providerID: "provider",
    mode: "build",
    agent: "build",
    path: { cwd: "/", root: "/" },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  },
  parts: [
    {
      id: "part-jscard",
      sessionID: "ses-jscard",
      messageID: "msg-jscard",
      type: "text",
      text: [
        "Here is a live card:",
        "",
        "```openui-lang",
        "root = Stack([card, button])",
        'card = JsCard("root.textContent = \\"JsCard alive\\"", "Orbit", 160, 100)',
        'button = Button("Ping", @ToAssistant("ping from card"), "primary")',
        "```",
        "",
        "Done.",
      ].join("\n"),
    },
  ],
}

const brokenMessage: ChatMessage = {
  ...message,
  info: { ...message.info, id: "msg-broken" },
  parts: [
    {
      id: "part-broken",
      sessionID: "ses-jscard",
      messageID: "msg-broken",
      type: "text",
      text: ["Broken block:", "", "```openui-lang", "this is not openui", "```"].join("\n"),
    },
  ],
}

const reasoningMessage: ChatMessage = {
  ...message,
  info: { ...message.info, id: "msg-reasoning" },
  parts: [
    {
      id: "part-reasoning-trace",
      sessionID: "ses-jscard",
      messageID: "msg-reasoning",
      type: "reasoning",
      text: ["## Plan", "", "**Bold step**: consider the trade-offs first.", "", "Then answer."].join("\n"),
      time: { start: Date.now() },
    } as never,
    {
      id: "part-reasoning-answer",
      sessionID: "ses-jscard",
      messageID: "msg-reasoning",
      type: "text",
      text: "Answer after thinking.",
    },
  ],
}

const longWord = "a".repeat(220)
const longURL = `https://example.com/${"p".repeat(180)}`
const longCodeLine = "const value = ".concat('"x"'.repeat(90), ";")

const clippingMessage: ChatMessage = {
  ...message,
  info: { ...message.info, id: "msg-clipping" },
  parts: [
    {
      id: "part-clipping",
      sessionID: "ses-jscard",
      messageID: "msg-clipping",
      type: "text",
      text: [
        `Unbroken word: ${longWord}`,
        "",
        `Long URL: ${longURL}`,
        "",
        "```ts",
        longCodeLine,
        "```",
        "",
        "| Feature | Details |",
        "| --- | --- |",
        `| Wrapping | ${longWord} |`,
        `| Link | ${longURL} |`,
      ].join("\n"),
    },
  ],
}

render(
  () => (
    <div class="m-app chat-screen" style={{ width: "390px", "min-height": "844px" }}>
      <style>{chatCss}</style>
      <div class="m-chat chat-thread" style={{ padding: "16px" }}>
        <MessageView message={userMessage} onAction={(text) => window.__openuiActions.push(text)} />
        <MessageView message={message} onAction={(text) => window.__openuiActions.push(text)} />
        <MessageView message={brokenMessage} onAction={(text) => window.__openuiActions.push(text)} />
        <MessageView message={reasoningMessage} onAction={(text) => window.__openuiActions.push(text)} />
        <MessageView message={clippingMessage} onAction={(text) => window.__openuiActions.push(text)} />
      </div>
    </div>
  ),
  document.getElementById("root")!,
)
