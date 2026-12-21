import { randomBytes, timingSafeEqual } from "node:crypto"
import { open, stat, type FileHandle } from "node:fs/promises"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import path from "node:path"
import { createInterface } from "node:readline"
import { createCatalog, wallpaperFolder, wallpaperFolderLabel } from "../src/main/catalog"
import { createWallpaperMediaServer, type WallpaperMediaServer } from "../src/main/media-server"
import { animatedImage } from "../src/shared/image-codec"
import { isRasterUploadType, maxBytesForType, mediaTypeForPath } from "../src/shared/media-types"
import { errorMessage, WallpaperError, type WallpaperErrorCode } from "../src/shared/wallpaper-error"
import { createLiveRenderer, type LiveSource } from "./live"

type RpcRequest = { id?: string; method: string; params?: Record<string, unknown> }
// Includes the base64 expansion of an 8 MiB animated image.
const MAX_RPC_BODY_BYTES = 12 * 1024 * 1024
const send = (payload: unknown): void => {
  process.stdout.write(`${JSON.stringify(payload)}\n`)
}
const text = (params: Record<string, unknown>, key: string): string => {
  const value = params[key]
  return typeof value === "string" ? value : ""
}
function parseRequest(raw: string): RpcRequest {
  const value: unknown = JSON.parse(raw)
  if (!value || typeof value !== "object" || !("method" in value) || typeof value.method !== "string") {
    throw new WallpaperError("image.readError")
  }
  const id = "id" in value && typeof value.id === "string" ? { id: value.id } : {}
  const params = "params" in value && typeof value.params === "object" && value.params !== null
    ? { params: Object.fromEntries(Object.entries(value.params)) } : {}
  return { method: value.method, ...id, ...params }
}
function constantTimeEquals(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8")
  const right = Buffer.from(b, "utf8")
  return left.length === right.length && timingSafeEqual(left, right)
}
function check(condition: unknown, code: WallpaperErrorCode): asserts condition {
  if (!condition) {
    throw new WallpaperError(code)
  }
}
function sniffRasterMime(bytes: Buffer): string | undefined {
  const signatures = [
    { bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), mime: "image/png" },
    { bytes: Buffer.from([0xff, 0xd8, 0xff]), mime: "image/jpeg" },
    { bytes: Buffer.from("GIF87a"), mime: "image/gif" },
    { bytes: Buffer.from("GIF89a"), mime: "image/gif" },
  ]
  const webp = bytes.length >= 12 && bytes.toString("latin1", 0, 4) === "RIFF" &&
    bytes.toString("latin1", 8, 12) === "WEBP"
  return webp ? "image/webp" : signatures.find((entry) => bytes.subarray(0, entry.bytes.length).equals(entry.bytes))?.mime
}
function validateSize(size: number, max: number): void {
  check(size > 0 && size <= max, "image.sizeError")
}
async function readBytes(handle: FileHandle, size: number): Promise<Buffer> {
  const buffer = Buffer.alloc(size)
  let offset = 0
  while (offset < size) {
    const { bytesRead } = await handle.read(buffer, offset, size - offset, offset)
    if (bytesRead === 0) {
      break
    }
    offset += bytesRead
  }
  return buffer.subarray(0, offset)
}
async function readLocalUploadFile(filePath: string): Promise<{ name: string; dataUrl: string; animated: boolean }> {
  check(filePath && path.isAbsolute(filePath), "image.readError")
  const extMime = mediaTypeForPath(filePath)
  check(extMime && isRasterUploadType(extMime), "image.typeError")
  const handle = await open(filePath, "r")
  try {
    const info = await handle.stat()
    check(info.isFile(), "image.readError")
    const maxBytes = maxBytesForType(extMime)
    validateSize(info.size, maxBytes)
    const bytes = await readBytes(handle, info.size)
    validateSize(bytes.length, maxBytes)
    const sniffed = sniffRasterMime(bytes)
    check(sniffed, "image.decodeError")
    const mime = sniffed === "image/png" && extMime === "image/apng" ? "image/apng" : sniffed
    return { name: path.basename(filePath), dataUrl: `data:${mime};base64,${bytes.toString("base64")}`,
      animated: animatedImage(bytes, mime) }
  } finally {
    await handle.close()
  }
}
async function verifyDirectory(folder: string): Promise<void> {
  try {
    check((await stat(folder)).isDirectory(), "folders.notDirectory")
  } catch (error) {
    if (error instanceof WallpaperError) {
      throw error
    }
    throw new WallpaperError("folders.notDirectory", { cause: error })
  }
}
async function readJsonBody(request: IncomingMessage): Promise<RpcRequest> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    total += buffer.length
    check(total <= MAX_RPC_BODY_BYTES, "image.readError")
    chunks.push(buffer)
  }
  return parseRequest(Buffer.concat(chunks).toString("utf8"))
}
function writeJson(response: ServerResponse, status: number, payload: unknown): void {
  const body = Buffer.from(JSON.stringify(payload), "utf8")
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length, "Cache-Control": "no-store" })
  response.end(body)
}
const formatCause = (cause: unknown): string => {
  const value = cause instanceof Error ? cause.message : cause
  return typeof value === "string" ? value : JSON.stringify(value)
}

function logError(error: unknown): void {
  const detail = error instanceof WallpaperError && error.detail ? `: ${error.detail}` : ""
  const cause = error instanceof Error && error.cause !== undefined ? ` (${formatCause(error.cause)})` : ""
  process.stderr.write(`${errorMessage(error)}${detail}${cause}\n`)
}

class Helper {
  configError = ""
  shuttingDown = false
  emitState = (): void => { send({ event: "state", state: this.currentState() }) }
  catalog = createCatalog("", this.emitState)
  media: WallpaperMediaServer | undefined
  apiPort = 0
  apiToken = randomBytes(32).toString("hex")
  live = createLiveRenderer({ pageUrl: (id) => `http://127.0.0.1:${this.apiPort}/live-page/${id}` })
  opChain = Promise.resolve()
  apiServer = createServer((request, response) => { this.http(request, response) })

  currentState() {
    const raw = this.catalog.state()
    const state = { ...raw, folderLabel: wallpaperFolderLabel(raw.folder) }
    return this.configError
      ? { ...state, ready: true, error: this.configError, folderError: this.configError } : state
  }
  enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.opChain.then(fn, fn)
    this.opChain = next.then(() => undefined, () => undefined)
    return next
  }
  async applyFolder(raw: unknown, requireValid: boolean): Promise<boolean> {
    let folder: string
    try {
      folder = wallpaperFolder(raw)
      if (folder) {
        await verifyDirectory(folder)
      }
    } catch (error) {
      if (requireValid) {
        throw error
      }
      this.configError = errorMessage(error)
      this.catalog.dispose()
      this.catalog = createCatalog("", this.emitState)
      this.emitState()
      return false
    }
    this.configError = ""
    if (folder !== this.catalog.state().folder) {
      this.catalog.dispose()
      this.catalog = createCatalog(folder, this.emitState)
    }
    const ok = await this.catalog.refresh()
    this.emitState()
    return ok
  }
  async handleRequest(request: RpcRequest): Promise<unknown> {
    const params = request.params ?? {}
    switch (request.method) {
      case "init":
      case "setFolder": { return this.changeFolder(request) }
      case "refresh": {
        const ok = await this.enqueue(async () => {
          const refreshed = await this.catalog.refresh()
          this.emitState()
          return refreshed
        })
        return { ok, state: this.currentState() }
      }
      case "state": { return { state: this.currentState() } }
      case "readImage": {
        return { dataUrl: await this.catalog.read({ id: text(params, "id"), version: text(params, "version") }) }
      }
      case "liveStart": { return this.startLive(params) }
      case "readLocalFile": { return readLocalUploadFile(text(params, "path")) }
      default: { throw new WallpaperError("image.readError", { detail: `Unknown method: ${request.method}` }) }
    }
  }
  async changeFolder(request: RpcRequest): Promise<unknown> {
    const folder = text(request.params ?? {}, "folder")
    const raw = request.method === "init" ? folder.trim() || undefined : folder
    const ok = await this.enqueue(() => this.applyFolder(raw, request.method === "setFolder" && !!folder))
    return { ok, folder: this.catalog.state().folder, state: this.currentState() }
  }
  async liveSource(params: Record<string, unknown>, fit: "cover" | "contain"): Promise<LiveSource> {
    const dataUrl = text(params, "dataUrl")
    if (dataUrl.startsWith("data:image/")) {
      return { kind: "image", dataUrl, fit }
    }
    const request = { id: text(params, "id"), version: text(params, "version") }
    if (params["kind"] === "html" || params["kind"] === "video") {
      check(this.media, "media.unavailable")
      const url = await this.media.source(request)
      return params["kind"] === "html" ? { kind: "url", url } : { kind: "video", url, fit }
    }
    return { kind: "image", dataUrl: await this.catalog.read(request), fit }
  }
  async startLive(params: Record<string, unknown>): Promise<unknown> {
    const fit = params["fit"] === "contain" ? "contain" : "cover"
    const key = text(params, "key") || randomBytes(8).toString("hex")
    const started = await this.live.start({ key: `${key}:${fit}`, source: await this.liveSource(params, fit),
      width: typeof params["width"] === "number" ? params["width"] : 1280,
      height: typeof params["height"] === "number" ? params["height"] : 800 })
    return { url: `ws://127.0.0.1:${this.apiPort}/live/${started.session}`, width: started.width, height: started.height }
  }
  http(request: IncomingMessage, response: ServerResponse): void {
    const match = /^\/live-page\/([0-9a-f]{32})$/.exec(request.url ?? "")
    if (request.method === "GET" && match?.[1]) {
      const page = this.live.page(match[1])
      if (!page) {
        writeJson(response, 404, { ok: false })
        return
      }
      const body = Buffer.from(page.html, "utf8")
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Length": body.length,
        "Content-Security-Policy": page.csp, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" })
      response.end(body)
      return
    }
    const auth = request.headers.authorization ?? ""
    if (request.method !== "POST" || request.url !== "/rpc" || !constantTimeEquals(auth, `Bearer ${this.apiToken}`)) {
      writeJson(response, 404, { ok: false, error: "image.readError" })
      return
    }
    void readJsonBody(request).then((req) => this.handleRequest(req)).then(
      (result) => { writeJson(response, 200, { ok: true, result }) },
      (error: unknown) => {
        logError(error)
        writeJson(response, 200, { ok: false, error: errorMessage(error) })
      },
    )
  }
  shutdown = (): void => {
    if (this.shuttingDown) {
      return
    }
    this.shuttingDown = true
    this.live.dispose()
    this.catalog.dispose()
    this.media?.dispose()
    this.apiServer.close()
    this.apiServer.closeAllConnections()
    // Let browser exit handlers and delayed profile removal finish before Node exits.
    process.stdin.destroy()
    process.exitCode = 0
  }
  async start(): Promise<void> {
    this.media = await createWallpaperMediaServer((request, signal) => this.catalog.openMedia(request, signal), {
      onError() { /* Media errors reach the caller as HTTP status codes. */ },
    })
    this.apiServer.on("upgrade", (request, socket) => {
      socket.on("error", () => socket.destroy())
      const match = /^\/live\/([0-9a-f]{32})$/.exec(request.url ?? "")
      if (!match?.[1] || !constantTimeEquals(request.headers.authorization ?? "", `Bearer ${this.apiToken}`)) {
        socket.end("HTTP/1.1 404 Not Found\r\n\r\n", () => socket.destroy())
        return
      }
      this.live.upgrade(request, socket, match[1])
    })
    await new Promise<void>((resolve, reject) => {
      this.apiServer.once("error", reject)
      this.apiServer.listen(0, "127.0.0.1", () => {
        this.apiServer.removeListener("error", reject)
        resolve()
      })
    })
    const address = this.apiServer.address()
    check(address && typeof address !== "string", "media.unavailable")
    this.apiPort = address.port
    this.listenStdin()
    process.on("SIGTERM", this.shutdown)
    process.on("SIGINT", this.shutdown)
    send({ event: "ready", apiPort: this.apiPort, apiToken: this.apiToken })
  }
  listenStdin(): void {
    let inFlight = 0
    let closed = false
    const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
    rl.on("line", (line) => {
      let request: RpcRequest
      try {
        request = parseRequest(line.trim())
      } catch {
        return
      }
      inFlight += 1
      void this.handleRequest(request).then(
        (result) => { send({ id: request.id, ok: true, result }) },
        (error: unknown) => { send({ id: request.id, ok: false, error: errorMessage(error) }) },
      ).finally(() => {
        inFlight -= 1
        if (closed && inFlight === 0) {
          this.shutdown()
        }
      })
    })
    rl.on("close", () => {
      closed = true
      if (inFlight === 0) {
        this.shutdown()
      }
    })
  }
}
void new Helper().start().catch((error: unknown) => {
  send({ event: "fatal", error: errorMessage(error) })
  process.exit(1)
})
