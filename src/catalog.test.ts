import { afterEach, expect, spyOn, test } from "bun:test"
import * as fs from "node:fs"
import * as promises from "node:fs/promises"
import { mkdir, mkdtemp, realpath, rename, rm, symlink, truncate } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { createCatalog, wallpaperFolder, wallpaperFolderLabel } from "./catalog"
import { selectedWallpaper, wallpaperCatalog } from "./model"
import { initial } from "./preferences"

const directories: string[] = []
const catalogs: ReturnType<typeof createCatalog>[] = []
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1" fill="red"/></svg>'
const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aIOsAAAAASUVORK5CYII=", "base64")

afterEach(async () => {
  catalogs.splice(0).forEach((catalog) => catalog.dispose())
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })))
})

test("discovers nested additions without reading or publishing full image contents", async () => {
  const directory = await fixture()
  const folder = path.join(directory, "images")
  const catalog = tracked(folder)
  expect(catalog.state().ready).toBe(false)
  expect(await catalog.refresh()).toBe(false)
  expect(catalog.state().ready).toBe(true)
  expect(catalog.state().images).toEqual([])
  expect(catalog.state().error).toContain("ENOENT")
  await mkdir(path.join(folder, "nested"), { recursive: true })
  await mkdir(path.join(directory, "wallpapers"))
  await Bun.write(path.join(folder, "nested", "ocean.SVG"), svg)
  await Bun.write(path.join(folder, "example.svg"), svg)
  await Bun.write(path.join(directory, "wallpapers", "outside.svg"), svg)
  await Bun.write(path.join(folder, "ignored.txt"), svg)
  await catalog.refresh()
  expect(catalog.state().error).toBe("")
  expect(catalog.state().images.map((image) => image.title).sort()).toEqual(["example", path.join("nested", "ocean")])
  expect(JSON.stringify(catalog.state())).not.toContain("data:image")
  const images = catalog.state().images
  await catalog.refresh()
  expect(catalog.state().images).toBe(images)
  await Bun.write(path.join(folder, "new.svg"), svg)
  await catalog.until(() => catalog.state().images.length === 3)
  expect(catalog.state().images.some((image) => image.title === "new")).toBe(true)
})

test("loads selected bytes on demand and retains selection through edits, removal and restoration", async () => {
  const directory = await fixture({ "ocean.svg": svg })
  const file = path.join(directory, "ocean.svg")
  const catalog = tracked(directory)
  await catalog.refresh()
  const settings = { ...initial, preset: `file:${encodeURIComponent(file)}` }
  const selected = () => selectedWallpaper(settings, wallpaperCatalog(catalog.state().images))
  const original = selected()!
  expect(await catalog.read(original)).toContain(Buffer.from(svg).toString("base64"))
  await Bun.write(file, svg.replace("red", "blue"))
  await expect(catalog.read(original)).rejects.toThrow("changed")
  await catalog.refresh()
  await expect(catalog.read(original)).rejects.toThrow("changed")
  expect(await catalog.read(selected()!)).toContain(Buffer.from(svg.replace("red", "blue")).toString("base64"))
  await rm(file)
  await catalog.refresh()
  expect(selected()).toBeUndefined()
  await expect(catalog.read(original)).rejects.toThrow("missing")
  await Bun.write(file, svg)
  await catalog.refresh()
  expect(await catalog.read(selected()!)).toContain(Buffer.from(svg).toString("base64"))
})

test("keeps the catalog small for an 8 MiB image and excludes empty or oversized files", async () => {
  const directory = await fixture({ "pixel.png": pixel, "empty.svg": "", "large.svg": svg })
  await truncate(path.join(directory, "pixel.png"), 8 * 1024 * 1024)
  await truncate(path.join(directory, "large.svg"), 8 * 1024 * 1024 + 1)
  const catalog = tracked(directory)
  await catalog.refresh()
  expect(catalog.state().images.map((image) => image.title)).toEqual(["pixel"])
  expect(Buffer.byteLength(JSON.stringify(catalog.state()))).toBeLessThan(4096)
  expect(catalog.state().error).toBe("empty.svg: image.sizeError\nlarge.svg: image.sizeError")
  const image = catalog.state().images[0]!
  expect(Buffer.from((await catalog.read(image)).split(",")[1]!, "base64").length).toBe(8 * 1024 * 1024)
  await Promise.all(["empty.svg", "large.svg"].map((name) => rm(path.join(directory, name))))
  await catalog.refresh()
  expect(catalog.state().error).toBe("")
})

test("keeps canonical identities and same-stem files distinct while watching nested files through an alias", async () => {
  const directory = await fixture()
  const folder = path.join(directory, "images")
  const alias = path.join(directory, "alias")
  await mkdir(path.join(folder, "nested"), { recursive: true })
  await symlink(folder, alias)
  await Bun.write(path.join(folder, "example.svg"), svg)
  await Bun.write(path.join(folder, "example.png"), pixel)
  const catalog = tracked(alias)
  await catalog.refresh()
  const images = wallpaperCatalog(catalog.state().images)
  expect(images.map((image) => image.id).sort()).toEqual(["png", "svg"].map((extension) => `file:${encodeURIComponent(path.join(folder, `example.${extension}`))}`))
  expect(images.map((image) => image.title)).toEqual(["example", "example"])
  await Bun.write(path.join(folder, "nested", "new.svg"), svg)
  await catalog.until(() => catalog.state().images.length === 3)
  expect(catalog.state().images.find((image) => image.title === path.join("nested", "new"))?.id).toBe(`file:${encodeURIComponent(path.join(folder, "nested", "new.svg"))}`)
})

test("reattaches watching after the folder is deleted and recreated", async () => {
  const directory = await fixture()
  const folder = path.join(directory, "images")
  await mkdir(folder)
  const catalog = tracked(folder)
  await catalog.refresh()
  await rm(folder, { recursive: true })
  await catalog.until(() => catalog.state().error.includes("ENOENT"))
  await rename(await fixture({ "restored.svg": svg }), folder)
  await catalog.until(() => !catalog.state().error && catalog.state().images.length > 0)
  await Bun.write(path.join(folder, "another.svg"), svg)
  await catalog.until(() => catalog.state().images.length === 2)
  expect(catalog.state().images.map((image) => image.title)).toEqual(["another", "restored"])
})

test("a refresh requested during an active scan includes subsequent filesystem changes", async () => {
  const directory = await fixture()
  const catalog = tracked(directory)
  const first = catalog.refresh()
  await Bun.write(path.join(directory, "new.svg"), svg)
  await Promise.all([first, catalog.refresh()])
  expect(catalog.state().images.map((image) => image.title)).toEqual(["new"])
})

test("a refresh requested as a scan finishes includes subsequent filesystem changes", async () => {
  const directory = await fixture({ "first.svg": svg })
  const updated = Promise.withResolvers<boolean>()
  const catalog = tracked(directory, () => {
    if (catalog.state().images.length !== 1) return
    queueMicrotask(() => queueMicrotask(() => {
      fs.writeFileSync(path.join(directory, "second.svg"), svg)
      void catalog.refresh().then(updated.resolve, updated.reject)
    }))
  })
  await Promise.all([catalog.refresh(), updated.promise])
  expect(catalog.state().images.map((image) => image.title)).toEqual(["first", "second"])
})

test("reattaches watching when a missing folder reappears between observation and scanning", async () => {
  const directory = await fixture({ "restored.svg": svg })
  const realpath = spyOn(promises, "realpath").mockRejectedValueOnce(
    Object.assign(new Error("Folder was missing during observation"), { code: "ENOENT" }),
  )
  try {
    const catalog = tracked(directory)
    expect(await catalog.refresh()).toBe(true)
    expect(catalog.state().error).toBe("")
    expect(catalog.state().images.map((image) => image.title)).toEqual(["restored"])
  } finally {
    realpath.mockRestore()
  }
})

test("reports watcher errors without an automatic retry and recovers on explicit refresh", async () => {
  const directory = await fixture()
  const watch = spyOn(fs, "watch")
  try {
    const catalog = tracked(directory)
    await catalog.refresh()
    const calls = watch.mock.calls.length
    const result = watch.mock.results.at(-1)
    if (!result || result.type !== "return") throw new Error("No filesystem watcher was created")
    const close = spyOn(result.value, "close")
    result.value.emit("error", new Error("Watcher unavailable"))
    expect(close).toHaveBeenCalled()
    expect(catalog.state().error).toContain("Watcher unavailable")
    expect(watch.mock.calls).toHaveLength(calls)
    expect(await catalog.refresh()).toBe(true)
    expect(catalog.state().error).toBe("")
    const replacement = watch.mock.results.at(-1)
    if (!replacement || replacement.type !== "return") throw new Error("No replacement watcher was created")
    expect(replacement.value).not.toBe(result.value)
    await Bun.write(path.join(directory, "new.svg"), svg)
    // Native events are checked elsewhere; isolate error recovery from OS event timing.
    replacement.value.emit("change", "rename", "new.svg")
    await catalog.until(() => catalog.state().images.length > 0)
    expect(catalog.state().images[0]?.title).toBe("new")
  } finally {
    watch.mockRestore()
  }
})

test("reports folder failures without repeatedly publishing an unchanged error", async () => {
  const directory = await fixture({ "file.svg": svg })
  const file = path.join(directory, "file.svg")
  let updates = 0
  const catalog = tracked(file, () => { updates++ })
  await catalog.refresh()
  expect(catalog.state().error).toContain(file)
  await catalog.refresh()
  expect(updates).toBe(1)
})

test("uses one absolute folder, including the first legacy configured path", async () => {
  const directory = await fixture()
  expect(() => wallpaperFolder("relative")).toThrow("absolute path")
  expect(() => wallpaperFolder([false])).toThrow()
  expect(() => wallpaperFolder([])).toThrow()
  expect(wallpaperFolder(undefined)).toBe("")
  expect(wallpaperFolder(`${directory}/`)).toBe(directory)
  expect(wallpaperFolder([directory, path.join(directory, "other")])).toBe(directory)
  const home = os.homedir()
  expect(wallpaperFolderLabel(path.join(home, "Desktop", "wallpapers"))).toBe(`~${path.sep}Desktop${path.sep}wallpapers`)
  expect(wallpaperFolderLabel(home)).toBe("~")
  expect(wallpaperFolderLabel(path.join(home, "..", "other-user"))).toBe(path.join(home, "..", "other-user"))
  expect(wallpaperFolderLabel("")).toBe("")
})

test("rejects reads after cancellation and refuses reads or scans after disposal", async () => {
  const directory = await fixture({ "image.svg": svg })
  const catalog = tracked(directory)
  await catalog.refresh()
  const image = catalog.state().images[0]!
  await expect(catalog.read(image, AbortSignal.abort())).rejects.toThrow()
  catalog.dispose()
  await expect(catalog.read(image)).rejects.toThrow()
  expect(await catalog.refresh()).toBe(false)
})

test("no folder means an empty catalog without watchers or errors", async () => {
  const watch = spyOn(fs, "watch")
  try {
    const catalog = tracked(wallpaperFolder(undefined))
    expect(await catalog.refresh()).toBe(true)
    expect(catalog.state()).toEqual({ folder: "", ready: true, images: [], error: "" })
    expect(watch).not.toHaveBeenCalled()
  } finally {
    watch.mockRestore()
  }
})

function tracked(folder: string, changed = () => {}) {
  let updated = Promise.withResolvers<void>()
  const catalog = createCatalog(folder, () => { changed(); updated.resolve(); updated = Promise.withResolvers<void>() })
  catalogs.push(catalog)
  return {
    ...catalog,
    async until(predicate: () => boolean) {
      while (!predicate()) await updated.promise
    },
  }
}

async function fixture(files: Record<string, string | Buffer> = {}) {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), "opencode-wallpaper-test-")))
  directories.push(directory)
  await Promise.all(Object.entries(files).map(([name, contents]) => Bun.write(path.join(directory, name), contents)))
  return directory
}
