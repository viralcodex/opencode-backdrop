import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { pipeline } from "node:stream/promises"
import { Option, Schema } from "effect"
import type { OpenedWallpaperMedia } from "./catalog"
import { htmlSandboxCsp, ImageRequest } from "../shared/contract"
import { createConcurrencyLimiter } from "../shared/limiter"
import { isAbortError, WallpaperError } from "../shared/wallpaper-error"

const decodeImageRequestOption = Schema.decodeUnknownOption(ImageRequest)
const htmlPermissionsPolicy =
  "camera=(), microphone=(), geolocation=(), display-capture=(), fullscreen=(), autoplay=()"
const maxConcurrentMediaStreams = 16
const maxQueuedMediaRequests = 64
const rangePattern = /^bytes=(\d*)-(\d*)$/

export type ByteRangeResult =
  | { readonly kind: "none" }
  | { readonly kind: "valid"; readonly start: number; readonly end: number }
  | { readonly kind: "invalid" }

function parseSuffixRange(endPart: string, size: number): ByteRangeResult {
  const suffixLength = Number(endPart)
  if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
    return { kind: "invalid" }
  }
  return { kind: "valid", start: Math.max(0, size - suffixLength), end: size - 1 }
}

function parseBoundedRange(startPart: string, endPart: string, size: number): ByteRangeResult {
  const start = Number(startPart)
  const end = endPart ? Math.min(size - 1, Number(endPart)) : size - 1
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) {
    return { kind: "invalid" }
  }
  return { kind: "valid", start, end }
}

export function parseByteRange(header: string | undefined, size: number): ByteRangeResult {
  if (header === undefined) {
    return { kind: "none" }
  }
  const match = rangePattern.exec(header)
  if (!match) {
    return { kind: "invalid" }
  }
  const startPart = match[1] ?? ""
  const endPart = match[2] ?? ""
  if (!startPart && !endPart) {
    return { kind: "invalid" }
  }
  return startPart ? parseBoundedRange(startPart, endPart, size) : parseSuffixRange(endPart, size)
}

function tokenForRequest(secret: Buffer, request: typeof ImageRequest.Type): string {
  return createHmac("sha256", secret).update(`${request.id}\0${request.version}`).digest("hex")
}

function tokensEqual(provided: string, expected: string): boolean {
  const providedBytes = Buffer.from(provided, "utf8")
  const expectedBytes = Buffer.from(expected, "utf8")
  if (providedBytes.length !== expectedBytes.length) {
    return false
  }
  return timingSafeEqual(providedBytes, expectedBytes)
}

function responseHeaders(
  type: string,
  size: number,
  range: { start: number; end: number; partial: boolean },
): Record<string, string | number> {
  const isHtml = type === "text/html"
  const headers: Record<string, string | number> = {
    "Content-Type": isHtml ? "text/html; charset=utf-8" : type,
    "Content-Length": range.end - range.start + 1,
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  }
  if (isHtml) {
    headers["Content-Security-Policy"] = htmlSandboxCsp
    headers["Allow-CSP-From"] = "*"
    headers["Permissions-Policy"] = htmlPermissionsPolicy
    headers["Referrer-Policy"] = "no-referrer"
    headers["Cross-Origin-Resource-Policy"] = "same-origin"
  } else {
    headers["Access-Control-Allow-Origin"] = "*"
  }
  if (range.partial) {
    headers["Content-Range"] = `bytes ${range.start}-${range.end}/${size}`
  }
  return headers
}

export interface WallpaperMediaServerOptions {
  maxConcurrent?: number
  maxQueue?: number
  onError?: (error: unknown) => void
}

export interface WallpaperMediaServer {
  source(request: typeof ImageRequest.Type): Promise<string>
  dispose(): void
}

async function serveMediaRequest(options: {
  request: IncomingMessage
  response: ServerResponse
  secret: Buffer
  lifetimeSignal: AbortSignal
  limiter: ReturnType<typeof createConcurrencyLimiter>
  openMedia: (request: typeof ImageRequest.Type, signal?: AbortSignal) => Promise<OpenedWallpaperMedia>
}): Promise<void> {
  const { request, response, secret, lifetimeSignal, limiter, openMedia } = options
  const method = request.method ?? ""
  if (method !== "GET" && method !== "HEAD") {
    response.writeHead(404).end()
    return
  }
  const url = new URL(request.url ?? "", "http://127.0.0.1")
  const parsed = decodeImageRequestOption({
    id: url.searchParams.get("id"),
    version: url.searchParams.get("version"),
  })
  if (Option.isNone(parsed) || !tokensEqual(url.pathname.slice(1), tokenForRequest(secret, parsed.value))) {
    response.writeHead(404).end()
    return
  }
  const input = parsed.value
  const clientAbort = new AbortController()
  const onClose = () => {
    if (!response.writableEnded) {
      clientAbort.abort()
    }
  }
  response.once("close", onClose)
  const requestSignal = AbortSignal.any([lifetimeSignal, clientAbort.signal])
  const onAbort = () => {
    if (!response.writableEnded) {
      response.destroy()
    }
  }
  requestSignal.addEventListener("abort", onAbort, { once: true })
  try {
    await limiter.run(async (runSignal) => {
      const media = await openMedia(input, runSignal)
      try {
        const range = parseByteRange(request.headers.range, media.size)
        if (range.kind === "invalid") {
          response.writeHead(416, { "Content-Range": `bytes */${media.size}` }).end()
          return
        }
        const start = range.kind === "valid" ? range.start : 0
        const end = range.kind === "valid" ? range.end : media.size - 1
        const partial = range.kind === "valid"
        response.writeHead(partial ? 206 : 200, responseHeaders(media.type, media.size, { start, end, partial }))
        if (method === "HEAD") {
          response.end()
          return
        }
        await pipeline(media.file.createReadStream({ start, end, autoClose: false }), response, { signal: runSignal })
      } finally {
        await media.file.close()
      }
    }, requestSignal)
  } finally {
    requestSignal.removeEventListener("abort", onAbort)
    response.removeListener("close", onClose)
  }
}

export async function createWallpaperMediaServer(
  openMedia: (request: typeof ImageRequest.Type, signal?: AbortSignal) => Promise<OpenedWallpaperMedia>,
  options: WallpaperMediaServerOptions = {},
): Promise<WallpaperMediaServer> {
  const secret = randomBytes(32)
  const lifetime = new AbortController()
  const isDisposed = () => lifetime.signal.aborted
  const limiter = createConcurrencyLimiter(options.maxConcurrent ?? maxConcurrentMediaStreams, {
    maxQueue: options.maxQueue ?? maxQueuedMediaRequests,
  })

  const server = createServer((request, response) => {
    void serveMediaRequest({
      request,
      response,
      secret,
      lifetimeSignal: lifetime.signal,
      limiter,
      openMedia,
    }).catch((error: unknown) => {
      if (!isAbortError(error)) {
        options.onError?.(error)
      }
      if (!response.headersSent) {
        const status = error instanceof WallpaperError && error.code === "media.busy" ? 503 : 404
        response.writeHead(status).end()
      } else {
        response.destroy()
      }
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject)
      resolve()
    })
  })

  const address = server.address()
  if (!address || typeof address === "string") {
    server.close()
    throw new WallpaperError("media.unavailable")
  }

  return {
    async source(request: typeof ImageRequest.Type): Promise<string> {
      if (isDisposed()) {
        throw new WallpaperError("media.unavailable")
      }
      const media = await openMedia(request, lifetime.signal)
      await media.file.close()
      if (isDisposed()) {
        throw new WallpaperError("media.unavailable")
      }
      const token = tokenForRequest(secret, request)
      const params = new URLSearchParams({ id: request.id, version: request.version })
      return `http://127.0.0.1:${address.port}/${token}?${params.toString()}`
    },
    dispose(): void {
      if (isDisposed()) {
        return
      }
      lifetime.abort()
      server.close()
      server.closeAllConnections()
    },
  }
}
