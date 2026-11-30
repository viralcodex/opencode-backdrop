import { randomBytes } from "node:crypto"
import { createServer } from "node:http"
import { pipeline } from "node:stream/promises"
import { Schema } from "effect"
import { ImageRequest } from "./contract"
import type { createCatalog } from "./catalog"

const htmlPolicy = "default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'; sandbox allow-scripts"

export async function createWallpaperMediaServer(open: ReturnType<typeof createCatalog>["openMedia"]) {
  const token = randomBytes(24).toString("hex")
  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "", "http://127.0.0.1")
      if (url.pathname !== `/${token}` || !["GET", "HEAD"].includes(request.method ?? "")) {
        response.writeHead(404).end()
        return
      }
      const input = Schema.decodeUnknownSync(ImageRequest)({ id: url.searchParams.get("id"), version: url.searchParams.get("version") })
      const { file, size, type } = await open(input)
      try {
        const range = request.headers.range
        const match = range ? /^bytes=(\d*)-(\d*)$/.exec(range) : undefined
        const start = match ? match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2])) : 0
        const end = match?.[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1
        if (range && (!match || (!match[1] && !match[2]) || start > end || start >= size || !Number.isSafeInteger(start) || !Number.isSafeInteger(end))) {
          response.writeHead(416, { "Content-Range": `bytes */${size}` }).end()
          return
        }
        response.writeHead(range ? 206 : 200, {
          "Content-Type": type === "text/html" ? "text/html; charset=utf-8" : type,
          "Content-Length": end - start + 1,
          "Accept-Ranges": "bytes",
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          ...(type === "text/html" ? {
            "Content-Security-Policy": htmlPolicy,
            "Permissions-Policy": "camera=(), microphone=(), geolocation=(), display-capture=(), fullscreen=(), autoplay=()",
            "Referrer-Policy": "no-referrer",
          } : {}),
          ...(range ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}),
        })
        if (request.method === "HEAD") response.end()
        else await pipeline(file.createReadStream({ start, end, autoClose: false }), response)
      } finally {
        await file.close()
      }
    })().catch(() => {
      if (!response.headersSent) response.writeHead(404).end()
      else response.destroy()
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => { server.removeListener("error", reject); resolve() })
  })
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Wallpaper media server is unavailable.")
  let disposed = false
  return {
    async source(request: typeof ImageRequest.Type) {
      if (disposed) throw new Error("Wallpaper media server is unavailable.")
      const media = await open(request)
      await media.file.close()
      if (disposed) throw new Error("Wallpaper media server is unavailable.")
      return `http://127.0.0.1:${address.port}/${token}?${new URLSearchParams(request)}`
    },
    dispose() {
      if (disposed) return
      disposed = true
      server.close()
      server.closeAllConnections()
    },
  }
}
