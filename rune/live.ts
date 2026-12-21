import { spawn, type ChildProcess } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdtemp, readdir, rm, stat } from "node:fs/promises"
import type { IncomingMessage } from "node:http"
import { Readable, Writable, type Duplex } from "node:stream"
import { tmpdir } from "node:os"
import path from "node:path"
import { WallpaperError } from "../src/shared/wallpaper-error"

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
const SESSION_IDLE_MS = 15_000
const BROWSER_IDLE_MS = 60_000
const MIN_FRAME_INTERVAL_MS = 16
const MAX_FRAME_DIMENSION = 960
const MAX_VIEWPORT = 1600
const MIN_VIEWPORT = 320
const PROFILE_PREFIX = "opencode-wallpaper-live-"
const MAX_CLIENT_FRAME_BYTES = 1024
const CDP_TIMEOUT_MS = 15_000
type CdpPipe = { send(message: string): void; close(): void }
type Viewport = { width: number; height: number }
type Page = { html: string; csp: string }
export type LiveSource =
  | { kind: "url"; url: string }
  | { kind: "video"; url: string; fit: "cover" | "contain" }
  | { kind: "image"; dataUrl: string; fit: "cover" | "contain" }
export interface LiveStartRequest extends Viewport { key: string; source: LiveSource }
type FrameClient = { socket: Duplex; wantsFrame: boolean; sentSeq: number }
type LiveSession = Viewport & {
  id: string; key: string; targetId: string; cdpSessionId: string
  frame: Buffer | undefined; frameSeq: number; clients: Set<FrameClient>
  idleTimer: ReturnType<typeof setTimeout> | undefined
  screencasting: boolean
  loaded: Promise<void>
  pendingAck: number | undefined; ackTimer: ReturnType<typeof setTimeout> | undefined
  lastAckAt: number; allowedUrls: Set<string>
}
export interface LiveRenderer {
  start(request: LiveStartRequest): Promise<Viewport & { session: string }>
  page(sessionId: string): Page | undefined
  upgrade(request: IncomingMessage, socket: Duplex, sessionId: string): void
  dispose(): void
}

function candidateBrowsers(): string[] {
  const override = process.env["OPENCODE_WALLPAPER_BROWSER"]
  const list = override ? [override] : []
  if (process.platform === "darwin") {
    const apps = ["Google Chrome.app/Contents/MacOS/Google Chrome", "Chromium.app/Contents/MacOS/Chromium",
      "Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "Brave Browser.app/Contents/MacOS/Brave Browser"]
    for (const root of ["/Applications", path.join(process.env["HOME"] ?? "", "Applications")]) {
      list.push(...apps.map((app) => path.join(root, app)))
    }
  } else if (process.platform === "win32") {
    const roots = [process.env["PROGRAMFILES"], process.env["PROGRAMFILES(X86)"], process.env["LOCALAPPDATA"]]
    const apps = ["Google/Chrome/Application/chrome.exe", "Microsoft/Edge/Application/msedge.exe",
      "Chromium/Application/chrome.exe"]
    for (const root of roots.filter((item): item is string => !!item)) {
      list.push(...apps.map((app) => path.join(root, app)))
    }
  } else {
    const names = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"]
    for (const dir of (process.env["PATH"] ?? "").split(path.delimiter).filter(Boolean)) {
      list.push(...names.map((name) => path.join(dir, name)))
    }
  }
  return list
}
export const findBrowser = (): string | undefined => candidateBrowsers().find(existsSync)
// SIGKILL can leave a profile behind. Only remove our directories older than a day.
async function removeStaleProfiles(): Promise<void> {
  const root = tmpdir()
  const cutoff = Date.now() - 24 * 60 * 60 * 1000
  for (const name of await readdir(root).catch(() => [])) {
    if (name.startsWith(PROFILE_PREFIX)) {
      const dir = path.join(root, name)
      const info = await stat(dir).catch(() => undefined)
      if (info?.isDirectory() && info.mtimeMs < cutoff) {
        await rm(dir, { recursive: true, force: true }).catch(() => undefined)
      }
    }
  }
}
function clampViewport(width: number, height: number): Viewport {
  const w = Number.isFinite(width) && width > 0 ? width : 1280
  const h = Number.isFinite(height) && height > 0 ? height : 800
  const scale = Math.min(1, MAX_VIEWPORT / Math.max(w, h))
  return { width: Math.max(MIN_VIEWPORT, Math.round(w * scale)),
    height: Math.max(MIN_VIEWPORT, Math.round(h * scale)) }
}
const frameScale = (size: Viewport): number => Math.min(1, MAX_FRAME_DIMENSION / Math.max(size.width, size.height))
const escapeAttr = (value: string): string => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")
function wrapperPage(source: Exclude<LiveSource, { kind: "url" }>): Page {
  const style = "html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#000}" +
    `video,img{display:block;width:100%;height:100%;object-fit:${source.fit === "contain" ? "contain" : "cover"}}`
  const media = source.kind === "video"
    ? `<video src="${escapeAttr(source.url)}" autoplay muted loop playsinline></video>`
    : `<img src="${escapeAttr(source.dataUrl)}" alt="">`
  const mediaOrigin = source.kind === "video" ? new URL(source.url).origin : "data:"
  return {
    html: `<!doctype html><html><head><meta charset="utf-8"><style>${style}</style></head><body>${media}</body></html>`,
    csp: ["default-src 'none'", "style-src 'unsafe-inline'", `media-src ${mediaOrigin}`, "img-src data:",
      "base-uri 'none'", "form-action 'none'"].join("; "),
  }
}
function encodeFrame(opcode: number, payload: Buffer): Buffer {
  const length = payload.length
  let header: Buffer
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, length])
  } else if (length < 65536) {
    header = Buffer.alloc(4)
    header[0] = 0x80 | opcode
    header[1] = 126
    header.writeUInt16BE(length, 2)
  } else {
    header = Buffer.alloc(10)
    header[0] = 0x80 | opcode
    header[1] = 127
    header.writeBigUInt64BE(BigInt(length), 2)
  }
  return Buffer.concat([header, payload])
}
function frameHeader(buffer: Buffer): { length: number; offset: number; masked: boolean } | undefined {
  if (buffer.length < 2) {
    return undefined
  }
  const second = buffer[1] ?? 0
  const masked = (second & 0x80) !== 0
  let length = second & 0x7f
  let offset = 2
  if (length === 126 || length === 127) {
    offset = length === 126 ? 4 : 10
    if (buffer.length < offset) {
      return undefined
    }
    length = offset === 4 ? buffer.readUInt16BE(2) : Number(buffer.readBigUInt64BE(2))
  }
  return { length, offset, masked }
}
function parseClientFrame(buffer: Buffer): { opcode: number; payload: Buffer; size: number } | undefined {
  const header = frameHeader(buffer)
  if (!header) {
    return undefined
  }
  const { length, offset, masked } = header
  const maskBytes = masked ? 4 : 0
  if (buffer.length < offset + maskBytes + length) {
    return undefined
  }
  const payload = Buffer.from(buffer.subarray(offset + maskBytes, offset + maskBytes + length))
  if (masked) {
    for (let i = 0; i < payload.length; i++) {
      payload[i] = (payload[i] ?? 0) ^ (buffer[offset + i % 4] ?? 0)
    }
  }
  return { opcode: (buffer[0] ?? 0) & 0x0f, payload, size: offset + maskBytes + length }
}
function invalidClientHeader(header: ReturnType<typeof frameHeader>, bufferedSize: number): boolean {
  return header ? !header.masked || header.length > MAX_CLIENT_FRAME_BYTES : bufferedSize > MAX_CLIENT_FRAME_BYTES
}
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? Object.fromEntries(Object.entries(value)) : {}
function stringField(value: unknown, key: string): string {
  const field = record(value)[key]
  if (typeof field !== "string") {
    throw new WallpaperError("live.unavailable")
  }
  return field
}

class Renderer implements LiveRenderer {
  sessions = new Map<string, LiveSession>()
  pages = new Map<string, Page>()
  browser: ChildProcess | undefined
  profileDir: string | undefined
  cdp: CdpPipe | undefined
  cdpReady: Promise<CdpPipe> | undefined
  nextCdpId = 0
  pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
  loadWaiters = new Map<string, () => void>()
  browserIdleTimer: ReturnType<typeof setTimeout> | undefined
  disposed = false
  constructor(readonly options: { pageUrl: (sessionId: string) => string }) {}

  shutdownBrowser(): void {
    clearTimeout(this.browserIdleTimer)
    this.browserIdleTimer = undefined
    this.cdp?.close()
    this.cdp = undefined
    this.cdpReady = undefined
    for (const waiter of this.pending.values()) {
      waiter.reject(new WallpaperError("live.unavailable"))
    }
    this.pending.clear()
    if (this.browser?.exitCode === null) {
      this.browser.kill()
    }
    this.browser = undefined
    const dir = this.profileDir
    this.profileDir = undefined
    if (dir) {
      setTimeout(() => {
        void rm(dir, { recursive: true, force: true }).catch(() => undefined)
      }, 1000)
    }
  }
  scheduleBrowserIdle(): void {
    if (this.disposed) {
      return
    }
    clearTimeout(this.browserIdleTimer)
    this.browserIdleTimer = setTimeout(() => {
      this.browserIdleTimer = undefined
      if (this.sessions.size === 0) {
        this.shutdownBrowser()
      }
    }, BROWSER_IDLE_MS)
  }
  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<unknown> {
    const pipe = this.cdp
    if (!pipe) {
      return Promise.reject(new WallpaperError("live.unavailable"))
    }
    const id = ++this.nextCdpId
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new WallpaperError("live.unavailable", { detail: `CDP timed out: ${method}` }))
      }, CDP_TIMEOUT_MS)
      this.pending.set(id, {
        resolve(value) {
          clearTimeout(timer)
          resolve(value)
        },
        reject(error) {
          clearTimeout(timer)
          reject(error)
        },
      })
      try {
        pipe.send(JSON.stringify({ id, method, params, sessionId }))
      } catch (error) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(new WallpaperError("live.unavailable", { cause: error }))
      }
    })
  }
  handleCdpMessage(raw: string): void {
    let message: Record<string, unknown>
    try {
      message = record(JSON.parse(raw))
    } catch {
      return
    }
    const id = message["id"]
    if (typeof id === "number") {
      this.handleCdpResponse(id, message)
      return
    }
    const sessionId = message["sessionId"]
    if (typeof sessionId !== "string") {
      return
    }
    if (message["method"] === "Page.loadEventFired") {
      this.loadWaiters.get(sessionId)?.()
      this.loadWaiters.delete(sessionId)
    } else if (message["method"] === "Page.screencastFrame") {
      this.receiveFrame(sessionId, record(message["params"]))
    } else if (message["method"] === "Fetch.requestPaused") {
      this.interceptRequest(sessionId, record(message["params"]))
    }
  }
  handleCdpResponse(id: number, message: Record<string, unknown>): void {
    const waiter = this.pending.get(id)
    this.pending.delete(id)
    if (message["error"]) {
      waiter?.reject(new WallpaperError("live.unavailable", { detail: JSON.stringify(message["error"]) }))
    } else {
      waiter?.resolve(message["result"])
    }
  }
  interceptRequest(id: string, params: Record<string, unknown>): void {
    const session = [...this.sessions.values()].find((item) => item.cdpSessionId === id)
    const requestId = params["requestId"]
    const url = record(params["request"])["url"]
    if (typeof requestId !== "string") {
      return
    }
    // CSP does not block a document navigating itself. Only our exact signed local resources may load.
    const allowed = typeof url === "string" &&
      (/^(?:data|blob):/.test(url) || session?.allowedUrls.has(url.split("#")[0] ?? url))
    const method = allowed ? "Fetch.continueRequest" : "Fetch.failRequest"
    const input = allowed ? { requestId } : { requestId, errorReason: "BlockedByClient" }
    void this.send(method, input, id).catch(() => undefined)
  }
  receiveFrame(id: string, params: Record<string, unknown>): void {
    const session = [...this.sessions.values()].find((item) => item.cdpSessionId === id)
    const ack = params["sessionId"]
    const data = params["data"]
    if (session && typeof data === "string" && typeof ack === "number") {
      session.pendingAck = ack
      this.storeFrame(session, Buffer.from(data, "base64"))
    }
  }
  async launchBrowser(): Promise<CdpPipe> {
    const program = findBrowser()
    if (!program) {
      throw new WallpaperError("live.browserMissing")
    }
    void removeStaleProfiles().catch(() => undefined)
    this.profileDir = await mkdtemp(path.join(tmpdir(), PROFILE_PREFIX))
    if (this.disposed) {
      this.shutdownBrowser()
      throw new WallpaperError("live.unavailable")
    }
    // Pipe ownership makes Chromium exit with the helper, even after SIGKILL.
    const child = spawn(program, ["--headless=new", "--remote-debugging-pipe", `--user-data-dir=${this.profileDir}`,
      "--no-first-run", "--no-default-browser-check", "--mute-audio", "--hide-scrollbars", "--disable-extensions",
      "--disable-sync", "--disable-background-networking", "--disable-component-update", "--disable-default-apps",
      "--disable-features=Translate,MediaRouter,OptimizationHints", "--autoplay-policy=no-user-gesture-required",
      "--renderer-process-limit=2", "--no-startup-window"], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] })
    this.browser = child
    const lost = () => {
      if (this.browser !== child) {
        return
      }
      this.shutdownBrowser()
      for (const session of [...this.sessions.values()]) {
        this.closeSession(session, false)
      }
    }
    child.once("error", lost)
    child.once("exit", lost)
    const input = child.stdio[3]
    const output = child.stdio[4]
    if (!(input instanceof Writable) || !(output instanceof Readable)) {
      this.shutdownBrowser()
      throw new WallpaperError("live.unavailable", { detail: "browser pipe unavailable" })
    }
    const pipe: CdpPipe = {
      send: (message) => { input.write(`${message}\0`) },
      close: () => { input.end() },
    }
    let buffered = ""
    output.on("data", (chunk: Buffer) => {
      buffered += chunk.toString("utf8")
      let end = buffered.indexOf("\0")
      while (end !== -1) {
        this.handleCdpMessage(buffered.slice(0, end))
        buffered = buffered.slice(end + 1)
        end = buffered.indexOf("\0")
      }
    })
    input.on("error", () => undefined)
    this.cdp = pipe
    try {
      // send() bounds startup with the same 15-second CDP timeout as every later command.
      await this.send("Browser.getVersion")
    } catch (error) {
      this.shutdownBrowser()
      throw error
    }
    return pipe
  }
  ensureBrowser(): Promise<CdpPipe> {
    clearTimeout(this.browserIdleTimer)
    this.browserIdleTimer = undefined
    return this.cdpReady ??= this.launchBrowser().catch((error: unknown) => {
      this.cdpReady = undefined
      throw error
    })
  }
  acknowledge(session: LiveSession): void {
    const ack = session.pendingAck
    if (ack === undefined || session.ackTimer) {
      return
    }
    const wait = session.lastAckAt + MIN_FRAME_INTERVAL_MS - Date.now()
    if (wait > 0) {
      session.ackTimer = setTimeout(() => {
        session.ackTimer = undefined
        this.acknowledge(session)
      }, wait)
      return
    }
    session.pendingAck = undefined
    session.lastAckAt = Date.now()
    void this.send("Page.screencastFrameAck", { sessionId: ack }, session.cdpSessionId).catch(() => undefined)
  }
  deliver(session: LiveSession, client: FrameClient): void {
    if (!client.wantsFrame || client.socket.destroyed) {
      return
    }
    if (!session.frame || client.sentSeq === session.frameSeq) {
      this.acknowledge(session)
      return
    }
    client.wantsFrame = false
    client.sentSeq = session.frameSeq
    client.socket.write(encodeFrame(0x2, session.frame))
    this.acknowledge(session) // Capture the next frame while the window decodes this one.
  }
  closeSession(session: LiveSession, closeTarget: boolean): void {
    if (!this.sessions.has(session.id)) {
      return
    }
    this.sessions.delete(session.id)
    this.loadWaiters.get(session.cdpSessionId)?.()
    this.loadWaiters.delete(session.cdpSessionId)
    this.pages.delete(session.id)
    clearTimeout(session.idleTimer)
    clearTimeout(session.ackTimer)
    session.clients.forEach((client) => client.socket.destroy())
    session.clients.clear()
    if (closeTarget && this.cdp) {
      void this.send("Target.closeTarget", { targetId: session.targetId }).catch(() => undefined)
    }
    if (!this.disposed && this.sessions.size === 0) {
      this.scheduleBrowserIdle()
    }
  }
  storeFrame(session: LiveSession, frame: Buffer): void {
    session.frame = frame
    session.frameSeq++
    for (const client of session.clients) {
      this.deliver(session, client)
    }
  }
  async seedFrame(session: LiveSession): Promise<void> {
    const seq = session.frameSeq
    const shot = record(await this.send("Page.captureScreenshot",
      { format: "jpeg", quality: 85 }, session.cdpSessionId))
    const data = shot["data"]
    if (typeof data === "string" && data && session.frameSeq === seq && this.sessions.has(session.id)) {
      this.storeFrame(session, Buffer.from(data, "base64"))
    }
  }
  async setScreencast(session: LiveSession, on: boolean): Promise<void> {
    if (session.screencasting === on) {
      return
    }
    session.screencasting = on
    try {
      await session.loaded
      if (!this.sessions.has(session.id) || session.screencasting !== on) {
        return
      }
      if (on) {
        const scale = frameScale(session)
        await this.send("Page.startScreencast", { format: "jpeg", quality: 75,
          maxWidth: Math.round(session.width * scale), maxHeight: Math.round(session.height * scale),
          everyNthFrame: 1 },
        session.cdpSessionId)
        if (!session.frame) {
          await this.seedFrame(session)
        }
      } else {
        clearTimeout(session.ackTimer)
        session.ackTimer = undefined
        session.pendingAck = undefined
        await this.send("Page.stopScreencast", {}, session.cdpSessionId)
      }
    } catch (error) {
      session.screencasting = !on
      throw error
    }
  }
  scheduleSessionIdle(session: LiveSession): void {
    clearTimeout(session.idleTimer)
    session.idleTimer = setTimeout(() => {
      session.idleTimer = undefined
      if (session.clients.size === 0) {
        this.closeSession(session, true)
      }
    }, SESSION_IDLE_MS)
  }
  async createSession(request: LiveStartRequest, viewport: Viewport): Promise<LiveSession> {
    await this.ensureBrowser()
    if (this.disposed) {
      throw new WallpaperError("live.unavailable")
    }
    const id = randomBytes(16).toString("hex")
    let targetId: string | undefined
    try {
      return await this.initializeSession(request, viewport, id, (target) => {
        targetId = target
      })
    } catch (error) {
      const session = this.sessions.get(id)
      if (session) {
        this.closeSession(session, true)
      } else {
        this.pages.delete(id)
        if (targetId) {
          void this.send("Target.closeTarget", { targetId }).catch(() => undefined)
        }
        if (this.sessions.size === 0) {
          this.scheduleBrowserIdle()
        }
      }
      throw error
    }
  }
  async initializeSession(request: LiveStartRequest, viewport: Viewport, id: string,
    rememberTarget: (target: string) => void): Promise<LiveSession> {
    let pageUrl: string
    if (request.source.kind === "url") {
      pageUrl = request.source.url
    } else {
      this.pages.set(id, wrapperPage(request.source))
      pageUrl = this.options.pageUrl(id)
    }
    const targetId = stringField(await this.send("Target.createTarget", { url: "about:blank" }), "targetId")
    rememberTarget(targetId)
    const cdpSessionId = stringField(await this.send("Target.attachToTarget", { targetId, flatten: true }), "sessionId")
    if (this.disposed) {
      throw new WallpaperError("live.unavailable")
    }
    const session: LiveSession = { ...viewport, id, key: request.key, targetId, cdpSessionId, frame: undefined,
      frameSeq: 0, clients: new Set(), idleTimer: undefined, screencasting: false, pendingAck: undefined,
      allowedUrls: new Set([pageUrl, ...(request.source.kind === "video" ? [request.source.url] : [])]),
      ackTimer: undefined, lastAckAt: 0, loaded: new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          this.loadWaiters.delete(cdpSessionId)
          resolve()
        }, 10_000)
        this.loadWaiters.set(cdpSessionId, () => {
          clearTimeout(timer)
          resolve()
        })
      }) }
    this.sessions.set(id, session)
    await this.send("Page.enable", {}, cdpSessionId)
    await this.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] }, cdpSessionId)
    await this.send("Emulation.setDeviceMetricsOverride", { ...viewport,
      deviceScaleFactor: frameScale(viewport), mobile: false }, cdpSessionId)
    await this.send("Page.navigate", { url: pageUrl }, cdpSessionId)
    this.scheduleSessionIdle(session)
    return session
  }
  async start(request: LiveStartRequest): Promise<Viewport & { session: string }> {
    if (this.disposed) {
      throw new WallpaperError("live.unavailable")
    }
    const viewport = clampViewport(request.width, request.height)
    const existing = [...this.sessions.values()].find((item) => item.key === request.key &&
      item.width === viewport.width && item.height === viewport.height)
    const session = existing ?? await this.createSession(request, viewport)
    const scale = frameScale(session)
    return { session: session.id, width: Math.round(session.width * scale), height: Math.round(session.height * scale) }
  }
  page(id: string): Page | undefined { return this.pages.get(id) }
  upgrade(request: IncomingMessage, socket: Duplex, sessionId: string): void {
    const session = this.sessions.get(sessionId)
    const key = request.headers["sec-websocket-key"]
    if (!session || typeof key !== "string") {
      socket.end("HTTP/1.1 404 Not Found\r\n\r\n", () => socket.destroy())
      return
    }
    const accept = createHash("sha1").update(key + WS_GUID).digest("base64")
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`)
    const client: FrameClient = { socket, wantsFrame: false, sentSeq: 0 }
    session.clients.add(client)
    clearTimeout(session.idleTimer)
    session.idleTimer = undefined
    void this.setScreencast(session, true).catch(() => undefined)
    this.listenClient(session, client)
  }
  listenClient(session: LiveSession, client: FrameClient): void {
    const { socket } = client
    let buffered = Buffer.alloc(0)
    socket.on("data", (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk])
      for (;;) {
        const header = frameHeader(buffered)
        if (invalidClientHeader(header, buffered.length)) {
          socket.destroy()
          return
        }
        const frame = parseClientFrame(buffered)
        if (!frame) {
          break
        }
        buffered = buffered.subarray(frame.size)
        if (frame.opcode === 0x8) {
          socket.destroy()
          return
        }
        if (frame.opcode === 0x9) {
          socket.write(encodeFrame(0xa, frame.payload))
        } else if (frame.opcode === 0x1) {
          client.wantsFrame = true
          this.deliver(session, client)
        }
      }
    })
    const drop = () => {
      if (session.clients.delete(client) && session.clients.size === 0 && this.sessions.has(session.id)) {
        void this.setScreencast(session, false).catch(() => undefined)
        this.scheduleSessionIdle(session)
      }
    }
    socket.on("close", drop)
    socket.on("error", drop)
  }
  dispose(): void {
    this.disposed = true
    for (const session of [...this.sessions.values()]) {
      this.closeSession(session, false)
    }
    this.shutdownBrowser()
  }
}
export function createLiveRenderer(options: { pageUrl: (sessionId: string) => string }): LiveRenderer {
  return new Renderer(options)
}
