// A WebSocket-shaped adapter for the one socket the renderer opens directly:
// the terminal PTY. The bytes still travel through the same WebRTC data
// channel as HTTP, so the desktop remains the only process with a sidecar
// connection.

export interface SocketHost {
  openSocket(socket: TunnelledWebSocket, path: string, query: string): void
  sendSocket(id: string, data: string, binary: boolean): void
  closeSocket(id: string, code: number, reason: string): void
}

type Listener = (event: Event) => void

export class TunnelledWebSocket extends EventTarget {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3

  readonly id = crypto.randomUUID()
  readonly url: string
  readonly protocol = ""
  readonly extensions = ""
  readonly bufferedAmount = 0
  binaryType: BinaryType = "blob"
  readyState = TunnelledWebSocket.CONNECTING
  onopen: ((event: Event) => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: ((event: Event) => void) | null = null
  onclose: ((event: CloseEvent) => void) | null = null

  private readonly queue: (string | ArrayBuffer)[] = []

  constructor(
    private readonly host: SocketHost,
    url: string | URL,
  ) {
    super()
    const parsed = new URL(url)
    this.url = parsed.href
    host.openSocket(this, parsed.pathname, parsed.search)
  }

  send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
    if (this.readyState === TunnelledWebSocket.CONNECTING) {
      if (typeof data === "string") this.queue.push(data)
      else if (data instanceof ArrayBuffer) this.queue.push(data)
      else if (ArrayBuffer.isView(data)) {
        const copy = new Uint8Array(data.byteLength)
        copy.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
        this.queue.push(copy.buffer)
      }
      return
    }
    if (this.readyState !== TunnelledWebSocket.OPEN) throw new DOMException("The socket is not open.", "InvalidStateError")
    this.write(data)
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState === TunnelledWebSocket.CLOSED || this.readyState === TunnelledWebSocket.CLOSING) return
    this.readyState = TunnelledWebSocket.CLOSING
    this.host.closeSocket(this.id, code, reason)
  }

  handleOpen(): void {
    if (this.readyState !== TunnelledWebSocket.CONNECTING) return
    this.readyState = TunnelledWebSocket.OPEN
    const event = new Event("open")
    this.emit("open", event)
    for (const queued of this.queue.splice(0)) this.write(queued)
  }

  handleMessage(data: string | ArrayBuffer): void {
    if (this.readyState !== TunnelledWebSocket.OPEN) return
    const event = new MessageEvent("message", { data })
    this.onmessage?.(event)
    this.dispatchEvent(event)
  }

  handleError(message: string): void {
    const event = new Event("error")
    this.onerror?.(event)
    this.dispatchEvent(event)
    this.finish(1006, message)
  }

  handleClose(code: number, reason: string): void {
    this.finish(code, reason)
  }

  private finish(code: number, reason: string): void {
    if (this.readyState === TunnelledWebSocket.CLOSED) return
    this.readyState = TunnelledWebSocket.CLOSED
    const event = new CloseEvent("close", { code, reason, wasClean: code === 1000 })
    this.onclose?.(event)
    this.dispatchEvent(event)
  }

  private write(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
    if (typeof data === "string") {
      this.host.sendSocket(this.id, data, false)
      return
    }
    if (data instanceof ArrayBuffer) {
      this.host.sendSocket(this.id, encode(data), true)
      return
    }
    if (ArrayBuffer.isView(data)) {
      const bytes = new Uint8Array(data.byteLength)
      bytes.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
      this.host.sendSocket(this.id, encode(bytes.buffer), true)
      return
    }
    if (data instanceof Blob) {
      void data.arrayBuffer().then((buffer) => this.host.sendSocket(this.id, encode(buffer), true))
    }
  }

  private emit(kind: "open", event: Event): void {
    if (kind === "open") this.onopen?.(event)
    this.dispatchEvent(event)
  }
}

function encode(value: ArrayBuffer): string {
  const bytes = new Uint8Array(value)
  let binary = ""
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return btoa(binary)
}

export function decodeSocketChunk(value: string): ArrayBuffer {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes.buffer
}
