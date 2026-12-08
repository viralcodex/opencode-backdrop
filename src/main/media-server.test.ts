import { afterEach, expect, test } from "bun:test"
import { mkdtemp, realpath, rm, truncate } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { createCatalog } from "./catalog"
import { createWallpaperMediaServer } from "./media-server"
import { StoredImage, wallpaperBlob } from "../renderer/image"
import { Schema } from "effect"

const directories: string[] = []
const catalogs: ReturnType<typeof createCatalog>[] = []
const servers: Awaited<ReturnType<typeof createWallpaperMediaServer>>[] = []

afterEach(async () => {
  servers.splice(0).forEach((server) => server.dispose())
  catalogs.splice(0).forEach((catalog) => catalog.dispose())
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })))
})

test("serves only current catalog media and isolates HTML", async () => {
  const { directory, catalog, server } = await fixture()
  await Bun.write(path.join(directory, "pond.html"), "<script>requestAnimationFrame(() => {})</script>")
  await Bun.write(path.join(directory, "pond.POSTER.PNG"), "poster")
  await Bun.write(path.join(directory, "pond.poster.webp"), "fallback poster")
  await Bun.write(path.join(directory, "loop.mp4"), "0123456789")
  await Bun.write(path.join(directory, "large.webm"), "0")
  await truncate(path.join(directory, "large.webm"), 9 * 1024 * 1024)
  await Bun.write(path.join(directory, "fish.gif"), "GIF89a")
  await catalog.refresh()
  const video = catalog.state().images.find((image) => image.title === "loop")!
  const html = catalog.state().images.find((image) => image.title === "pond")!
  expect(video.kind).toBe("video")
  expect(html.kind).toBe("html")
  expect(html.poster?.id).toBe(`file:${encodeURIComponent(await realpath(path.join(directory, "pond.POSTER.PNG")))}`)
  expect(catalog.state().images.some((image) => /poster/i.test(image.title))).toBe(false)
  expect(await catalog.read(html.poster!)).toBe("data:image/png;base64,cG9zdGVy")
  const previous = catalog.state().images
  await catalog.refresh()
  expect(catalog.state().images).toBe(previous)
  expect(catalog.state().images.find((image) => image.title === "large")?.kind).toBe("video")
  expect(catalog.state().images.find((image) => image.title === "fish")?.kind).toBeUndefined()
  const url = await server.source(video)
  const page = await fetch(await server.source(html))
  expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8")
  expect(page.headers.get("content-security-policy")).toContain("sandbox allow-scripts")
  expect(page.headers.get("content-security-policy")).toContain("default-src 'none'")
  expect(page.headers.get("permissions-policy")).toContain("camera=()")
  expect(page.headers.get("permissions-policy")).toContain("autoplay=()")
  expect(page.headers.get("referrer-policy")).toBe("no-referrer")
  await page.text()
  await Bun.write(path.join(directory, "pond.POSTER.PNG"), "new poster")
  await catalog.refresh()
  expect(catalog.state().images.find((image) => image.id === html.id)?.poster?.version).not.toBe(html.poster?.version)
  await expect(catalog.read(html.poster!)).rejects.toThrow("changed")
  await rm(path.join(directory, "pond.POSTER.PNG"))
  await catalog.refresh()
  const fallback = catalog.state().images.find((image) => image.id === html.id)!
  expect(fallback.poster?.id).toEndWith("pond.poster.webp")
  await rm(path.join(directory, "pond.poster.webp"))
  await catalog.refresh()
  expect(catalog.state().images.find((image) => image.id === html.id)?.poster).toBeUndefined()
  await expect(catalog.read(video)).rejects.toThrow("media URL")
  await Bun.write(path.join(directory, "loop.mp4"), "changed")
  expect((await fetch(url)).status).toBe(404)
  await expect(server.source({ id: "file:outside", version: "1" })).rejects.toThrow("missing")
  server.dispose()
  await expect(server.source(html)).rejects.toThrow("unavailable")
})

test.each(["mp4", "webm"])("serves %s ranges and rejects malformed or unauthorized requests", async (extension) => {
  const { directory, catalog, server } = await fixture()
  await Bun.write(path.join(directory, `loop.${extension}`), "0123456789")
  await catalog.refresh()
  const url = await server.source(catalog.state().images[0])
  const response = await fetch(url)
  expect(response.status).toBe(200)
  expect(response.headers.get("content-type")).toBe(`video/${extension}`)
  expect(response.headers.get("cache-control")).toBe("no-store")
  expect(response.headers.get("x-content-type-options")).toBe("nosniff")
  expect(response.headers.get("access-control-allow-origin")).toBe("*")
  expect(await response.text()).toBe("0123456789")
  for (const range of ["bytes=", "bytes=-", "bytes=-0", "bytes=5-2", "bytes=50-", "bytes=0-2,5-7", "bytes=9007199254740992-"]) {
    const response = await fetch(url, { headers: { Range: range } })
    expect(response.status).toBe(416)
    expect(response.headers.get("content-range")).toBe("bytes */10")
    await response.text()
  }
  for (const [range, contentRange, body] of [
    ["bytes=2-5", "bytes 2-5/10", "2345"],
    ["bytes=-3", "bytes 7-9/10", "789"],
    ["bytes=0-99", "bytes 0-9/10", "0123456789"],
    ["bytes=-99", "bytes 0-9/10", "0123456789"],
    ["bytes=0-", "bytes 0-9/10", "0123456789"],
  ] as const) {
    const response = await fetch(url, { headers: { Range: range } })
    expect(response.status).toBe(206)
    expect(response.headers.get("content-range")).toBe(contentRange)
    expect(await response.text()).toBe(body)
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
  expect(catalog.state().error).toBe("empty.mp4: image.videoSizeError\nlarge.html: image.sizeError\nlarge.webm: image.videoSizeError")
  const media = await catalog.openMedia(catalog.state().images[0])
  expect(media.size).toBe(256 * 1024 * 1024)
  await media.file.close()
  catalog.dispose()
  await expect(catalog.openMedia({ id: "file:missing", version: "1" })).rejects.toThrow("missing")
})

test("accepts animated image uploads without converting their bytes", () => {
  for (const type of ["gif", "webp", "apng"]) {
    const data = `data:image/${type};base64,R0lGODlh`
    expect(Schema.decodeUnknownSync(StoredImage)(data)).toBe(data)
    expect(wallpaperBlob(data).type).toBe(`image/${type}`)
  }
})

async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), "opencode-wallpaper-media-"))
  directories.push(directory)
  const catalog = createCatalog(directory, () => {})
  catalogs.push(catalog)
  const server = await createWallpaperMediaServer(catalog.openMedia)
  servers.push(server)
  return { directory, catalog, server }
}
