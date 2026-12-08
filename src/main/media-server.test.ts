import { afterEach, expect, test } from "bun:test"
import { mkdtemp, open, realpath, rm, truncate } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { createCatalog, type OpenedWallpaperMedia, type WallpaperCatalog } from "./catalog"
import { fileStamp } from "./catalog-scan"
import { createWallpaperMediaServer, parseByteRange, type WallpaperMediaServer } from "./media-server"
import { expectRejection } from "../test-utils"

const directories: string[] = []
const catalogs: WallpaperCatalog[] = []
const servers: WallpaperMediaServer[] = []

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.dispose()
  }
  for (const catalog of catalogs.splice(0)) {
    catalog.dispose()
  }
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })))
})

test("parses valid and invalid HTTP byte ranges deterministically", () => {
  expect(parseByteRange(undefined, 10)).toEqual({ kind: "none" })
  expect(parseByteRange("bytes=2-5", 10)).toEqual({ kind: "valid", start: 2, end: 5 })
  expect(parseByteRange("bytes=-3", 10)).toEqual({ kind: "valid", start: 7, end: 9 })
  expect(parseByteRange("bytes=0-99", 10)).toEqual({ kind: "valid", start: 0, end: 9 })
  expect(parseByteRange("bytes=-99", 10)).toEqual({ kind: "valid", start: 0, end: 9 })
  expect(parseByteRange("bytes=0-", 10)).toEqual({ kind: "valid", start: 0, end: 9 })
  for (const invalid of [
    "bytes=",
    "bytes=-",
    "bytes=-0",
    "bytes=5-2",
    "bytes=50-",
    "bytes=0-2,5-7",
    "bytes=9007199254740992-",
  ]) {
    expect(parseByteRange(invalid, 10)).toEqual({ kind: "invalid" })
  }
})

test("serves only current catalog media, scopes capability tokens per item, and isolates HTML", async () => {
  const { directory, catalog, server } = await fixture()
  await Bun.write(path.join(directory, "pond.html"), "<script>requestAnimationFrame(() => {})</script>")
  await Bun.write(path.join(directory, "pond.POSTER.PNG"), "poster")
  await Bun.write(path.join(directory, "pond.poster.webp"), "fallback poster")
  await Bun.write(path.join(directory, "loop.mp4"), "0123456789")
  await Bun.write(path.join(directory, "large.webm"), "0")
  await truncate(path.join(directory, "large.webm"), 9 * 1024 * 1024)
  await Bun.write(path.join(directory, "fish.gif"), "GIF89a")
  await catalog.refresh()

  const video = catalog.state().images.find((image) => image.title === "loop")
  const html = catalog.state().images.find((image) => image.title === "pond")
  expect(video?.kind).toBe("video")
  expect(html?.kind).toBe("html")
  if (!video || !html || !html.poster) {
    throw new Error("Expected video, html, and poster entries")
  }

  expect(html.poster.id).toBe(`file:${encodeURIComponent(await realpath(path.join(directory, "pond.POSTER.PNG")))}`)
  expect(catalog.state().images.some((image) => /poster/i.test(image.title))).toBe(false)
  expect(await catalog.read(html.poster)).toBe("data:image/png;base64,cG9zdGVy")

  const previous = catalog.state().images
  await catalog.refresh()
  expect(catalog.state().images).toBe(previous)
  expect(catalog.state().images.find((image) => image.title === "large")?.kind).toBe("video")
  expect(catalog.state().images.find((image) => image.title === "fish")?.kind).toBeUndefined()

  const videoUrl = await server.source(video)
  const htmlUrl = await server.source(html)

  // A token issued for HTML must not grant access to a different wallpaper's id/version.
  const crossAccess = new URL(htmlUrl)
  crossAccess.searchParams.set("id", video.id)
  crossAccess.searchParams.set("version", video.version)
  expect((await fetch(crossAccess)).status).toBe(404)

  const page = await fetch(htmlUrl)
  expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8")
  expect(page.headers.get("content-security-policy")).toContain("sandbox allow-scripts")
  expect(page.headers.get("content-security-policy")).toContain("default-src 'none'")
  expect(page.headers.get("content-security-policy")).toContain("connect-src 'none'")
  expect(page.headers.get("allow-csp-from")).toBe("*")
  expect(page.headers.get("permissions-policy")).toContain("camera=()")
  expect(page.headers.get("permissions-policy")).toContain("autoplay=()")
  expect(page.headers.get("referrer-policy")).toBe("no-referrer")
  expect(page.headers.get("cross-origin-resource-policy")).toBe("same-origin")
  expect(page.headers.get("access-control-allow-origin")).toBeNull()
  await page.text()

  await Bun.write(path.join(directory, "pond.POSTER.PNG"), "new poster")
  await catalog.refresh()
  expect(catalog.state().images.find((image) => image.id === html.id)?.poster?.version).not.toBe(html.poster.version)
  await expectRejection(catalog.read(html.poster), "image.missing")

  await rm(path.join(directory, "pond.POSTER.PNG"))
  await catalog.refresh()
  const fallback = catalog.state().images.find((image) => image.id === html.id)
  expect(fallback?.poster?.id).toEndWith("pond.poster.webp")

  await rm(path.join(directory, "pond.poster.webp"))
  await catalog.refresh()
  expect(catalog.state().images.find((image) => image.id === html.id)?.poster).toBeUndefined()
  await expectRejection(catalog.read(video), "image.useMediaUrl")

  await Bun.write(path.join(directory, "loop.mp4"), "changed")
  expect((await fetch(videoUrl)).status).toBe(404)
  await expectRejection(server.source({ id: "file:outside", version: "1" }), "image.missing")

  server.dispose()
  await expectRejection(server.source(html), "media.unavailable")
})

test("disposing the media server cancels queued requests cleanly and malformed queries return quiet 404", async () => {
  const gate = Promise.withResolvers<OpenedWallpaperMedia>()
  const firstEntered = Promise.withResolvers<undefined>()
  let queuedOpened = false
  let calls = 0
  const loggedErrors: unknown[] = []

  const directory = await mkdtemp(path.join(tmpdir(), "opencode-wallpaper-dispose-"))
  directories.push(directory)
  const filePath = path.join(directory, "clip.mp4")
  await Bun.write(filePath, "0123456789")
  const sampleHandle = await open(filePath, "r")
  const sampleInfo = await sampleHandle.stat()
  await sampleHandle.close()
  const version = fileStamp(sampleInfo)

  const server = await createWallpaperMediaServer(
    async (_request, signal) => {
      calls++
      if (calls === 1) {
        return { file: await open(filePath, "r"), size: sampleInfo.size, type: "video/mp4", version }
      }
      if (calls === 2) {
        firstEntered.resolve(undefined)
        return gate.promise
      }
      queuedOpened = true
      signal?.throwIfAborted()
      return { file: await open(filePath, "r"), size: sampleInfo.size, type: "video/mp4", version }
    },
    {
      maxConcurrent: 1,
      maxQueue: 4,
      onError(error) {
        loggedErrors.push(error)
      },
    },
  )
  servers.push(server)

  try {
    const url = await server.source({ id: "file:clip", version })
    const malformed = new URL(url)
    malformed.searchParams.delete("version")
    expect((await fetch(malformed)).status).toBe(404)
    expect(loggedErrors).toHaveLength(0)

    const firstFetch = fetch(url).catch(() => "aborted")
    await firstEntered.promise
    const queuedFetch = fetch(url).catch(() => "aborted")
    // Allow the second TCP request to enter the server queue before disposing.
    await new Promise((resolve) => {
      setTimeout(resolve, 25)
    })
    server.dispose()
    const [firstResult, queuedResult] = await Promise.all([firstFetch, queuedFetch])
    expect(firstResult).toBeDefined()
    expect(queuedResult).toBeDefined()
    expect(queuedOpened).toBe(false)
  } finally {
    gate.reject(new DOMException("Aborted", "AbortError"))
  }
})

test.each(["mp4", "webm"])("serves %s ranges and rejects malformed or unauthorized requests", async (extension) => {
  const { directory, catalog, server } = await fixture()
  await Bun.write(path.join(directory, `loop.${extension}`), "0123456789")
  await catalog.refresh()
  const first = catalog.state().images[0]
  if (!first) {
    throw new Error("Expected video wallpaper entry")
  }
  const url = await server.source(first)

  const response = await fetch(url)
  expect(response.status).toBe(200)
  expect(response.headers.get("content-type")).toBe(`video/${extension}`)
  expect(response.headers.get("cache-control")).toBe("no-store")
  expect(response.headers.get("x-content-type-options")).toBe("nosniff")
  expect(response.headers.get("access-control-allow-origin")).toBe("*")
  expect(await response.text()).toBe("0123456789")

  for (const range of [
    "bytes=",
    "bytes=-",
    "bytes=-0",
    "bytes=5-2",
    "bytes=50-",
    "bytes=0-2,5-7",
    "bytes=9007199254740992-",
  ]) {
    const rangeResponse = await fetch(url, { headers: { Range: range } })
    expect(rangeResponse.status).toBe(416)
    expect(rangeResponse.headers.get("content-range")).toBe("bytes */10")
    await rangeResponse.text()
  }

  for (const [range, contentRange, body] of [
    ["bytes=2-5", "bytes 2-5/10", "2345"],
    ["bytes=-3", "bytes 7-9/10", "789"],
    ["bytes=0-99", "bytes 0-9/10", "0123456789"],
    ["bytes=-99", "bytes 0-9/10", "0123456789"],
    ["bytes=0-", "bytes 0-9/10", "0123456789"],
  ] as const) {
    const rangeResponse = await fetch(url, { headers: { Range: range } })
    expect(rangeResponse.status).toBe(206)
    expect(rangeResponse.headers.get("content-range")).toBe(contentRange)
    expect(await rangeResponse.text()).toBe(body)
  }

  const head = await fetch(url, { method: "HEAD" })
  expect(head.headers.get("content-length")).toBe("10")
  expect(await head.text()).toBe("")

  for (const invalid of [new URL(url).origin, url.replace(new URL(url).pathname, "/wrong")]) {
    expect((await fetch(invalid)).status).toBe(404)
  }
  expect((await fetch(url, { method: "POST" })).status).toBe(404)

  const malformed = new URL(url)
  malformed.searchParams.delete("version")
  expect((await fetch(malformed)).status).toBe(404)
})

test("enforces separate image, HTML, and video limits", async () => {
  const { directory, catalog } = await fixture()
  for (const [name, size] of [
    ["max.mp4", 256 * 1024 * 1024],
    ["large.webm", 256 * 1024 * 1024 + 1],
    ["large.html", 8 * 1024 * 1024 + 1],
    ["empty.mp4", 0],
  ] as const) {
    await Bun.write(path.join(directory, name), "0")
    await truncate(path.join(directory, name), size)
  }
  await catalog.refresh()
  expect(catalog.state().images.map((image) => image.title)).toEqual(["max"])
  expect(catalog.state().error).toBe(
    "empty.mp4: image.videoSizeError\nlarge.html: image.sizeError\nlarge.webm: image.videoSizeError",
  )
  const first = catalog.state().images[0]
  if (!first) {
    throw new Error("Expected max.mp4 entry")
  }
  const media = await catalog.openMedia(first)
  expect(media.size).toBe(256 * 1024 * 1024)
  await media.file.close()
  catalog.dispose()
  const disposedError = await expectRejection(catalog.openMedia({ id: "file:missing", version: "1" }))
  expect(disposedError.name).toBe("AbortError")
})

async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), "opencode-wallpaper-media-"))
  directories.push(directory)
  const catalog = createCatalog(directory, () => undefined)
  catalogs.push(catalog)
  const server = await createWallpaperMediaServer((request, signal) => catalog.openMedia(request, signal))
  servers.push(server)
  return { directory, catalog, server }
}
