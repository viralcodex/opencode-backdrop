import { afterEach, expect, mock, spyOn, test } from "bun:test"
import * as fs from "node:fs"
import * as promises from "node:fs/promises"
import { mkdir, rename, rm, symlink, truncate } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { createCatalog, wallpaperFolder, wallpaperFolderLabel, type CatalogOptions } from "./catalog"
import { expectRejection, testResources } from "../test-utils"

const { fixture, track } = testResources()
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1" fill="red"/></svg>'
const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aIOsAAAAASUVORK5CYII=",
  "base64",
)

afterEach(() => {
  mock.restore()
})

function required<T>(value: T | undefined, label: string): T {
  if (value === undefined) {
    throw new Error(`Expected ${label} to be present`)
  }
  return value
}

async function setup(files: Record<string, string | Buffer>) {
  const directory = await fixture(files)
  const catalog = tracked(directory)
  await catalog.refresh()
  return { directory, catalog }
}

test("discovers nested additions without reading or publishing full image contents", async () => {
  const directory = await fixture()
  const folder = path.join(directory, "images")
  const catalog = tracked(folder)
  expect(catalog.state().ready).toBe(false)
  expect(await catalog.refresh()).toBe(false)
  expect(catalog.state().ready).toBe(true)
  expect(catalog.state().images).toEqual([])
  expect(catalog.state().error).toContain("ENOENT")
  expect(catalog.state().folderError).toContain("ENOENT")

  await mkdir(path.join(folder, "nested"), { recursive: true })
  await mkdir(path.join(directory, "wallpapers"))
  await Bun.write(path.join(folder, "nested", "ocean.SVG"), svg)
  await Bun.write(path.join(folder, "example.svg"), svg)
  await Bun.write(path.join(directory, "wallpapers", "outside.svg"), svg)
  await Bun.write(path.join(folder, "ignored.txt"), svg)

  expect(await catalog.refresh()).toBe(true)
  expect(catalog.state().error).toBe("")
  expect(catalog.state().folderError).toBeUndefined()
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
  const { directory, catalog } = await setup({ "ocean.svg": svg })
  const file = path.join(directory, "ocean.svg")
  const id = `file:${encodeURIComponent(file)}`
  const selected = () => catalog.state().images.find((image) => image.id === id)
  const original = required(selected(), "selected image")
  expect(await catalog.read(original)).toContain(Buffer.from(svg).toString("base64"))

  await Bun.write(file, svg.replace("red", "blue"))
  await expectRejection(catalog.read(original), "image.changed")
  await catalog.refresh()
  await expectRejection(catalog.read(original), "image.missing")

  const updated = required(selected(), "updated image")
  expect(await catalog.read(updated)).toContain(Buffer.from(svg.replace("red", "blue")).toString("base64"))

  await rm(file)
  await catalog.refresh()
  expect(selected()).toBeUndefined()
  await expectRejection(catalog.read(original), "image.missing")

  await Bun.write(file, svg)
  await catalog.refresh()
  const restored = required(selected(), "restored image")
  expect(await catalog.read(restored)).toContain(Buffer.from(svg).toString("base64"))
})

test("keeps the catalog small for an 8 MiB image and distinguishes per-file errors from folder errors", async () => {
  const directory = await fixture({ "pixel.png": pixel, "empty.svg": "", "large.svg": svg })
  await truncate(path.join(directory, "pixel.png"), 8 * 1024 * 1024)
  await truncate(path.join(directory, "large.svg"), 8 * 1024 * 1024 + 1)
  const catalog = tracked(directory)
  expect(await catalog.refresh()).toBe(true)
  expect(catalog.state().folderError).toBeUndefined()
  expect(catalog.state().images.map((image) => image.title)).toEqual(["pixel"])
  expect(Buffer.byteLength(JSON.stringify(catalog.state()))).toBeLessThan(4096)
  expect(catalog.state().error).toBe("empty.svg: image.sizeError\nlarge.svg: image.sizeError")

  const image = required(catalog.state().images[0], "pixel image")
  const dataUrl = await catalog.read(image)
  const encodedPayload = dataUrl.split(",")[1] ?? ""
  expect(Buffer.from(encodedPayload, "base64").length).toBe(8 * 1024 * 1024)

  await Promise.all(["empty.svg", "large.svg"].map((name) => rm(path.join(directory, name))))
  await catalog.refresh()
  expect(catalog.state().error).toBe("")
})

test("isolates unreadable nested subdirectories while failing refresh when the root folder itself is unreadable", async () => {
  const directory = await fixture({ "valid.svg": svg })
  const blocked = path.join(directory, "blocked")
  await mkdir(blocked)
  const originalReaddir = fs.promises.readdir.bind(fs.promises)
  let blockTarget = blocked
  const readdirSpy = spyOn(promises, "readdir").mockImplementation(
    ((target: fs.PathLike, options?: unknown) => {
      if (String(target) === blockTarget) {
        return Promise.reject(Object.assign(new Error("Permission denied"), { code: "EACCES" }))
      }
      // eslint-disable-next-line @typescript-eslint/no-unsafe-return -- Delegates to Node readdir.
      return Reflect.apply(originalReaddir, fs.promises, options === undefined ? [target] : [target, options])
    }) as typeof promises.readdir,
  )
  try {
    const catalog = tracked(directory)
    expect(await catalog.refresh()).toBe(true)
    expect(catalog.state().images.map((image) => image.title)).toEqual(["valid"])
    expect(catalog.state().error).toContain("blocked")
    expect(catalog.state().folderError).toBeUndefined()

    blockTarget = directory
    expect(await catalog.refresh()).toBe(false)
    expect(catalog.state().images).toEqual([])
    expect(catalog.state().folderError).toContain("Permission denied")
  } finally {
    readdirSpy.mockRestore()
  }
})

test("confines symlinks to the wallpaper root and reports truncation when the file cap is exceeded", async () => {
  const outer = await fixture({ "outside.svg": svg })
  const directory = await fixture({ "a.svg": svg, "b.svg": svg, "c.svg": svg })
  await symlink(outer, path.join(directory, "escape-link"))
  await symlink(path.join(outer, "outside.svg"), path.join(directory, "outside-file.svg"))

  const confined = tracked(directory)
  expect(await confined.refresh()).toBe(true)
  expect(confined.state().images.map((image) => image.title).sort()).toEqual(["a", "b", "c"])

  const limitedFiles = tracked(directory, () => undefined, { limits: { maxFiles: 2 } })
  expect(await limitedFiles.refresh()).toBe(true)
  expect(limitedFiles.state().images).toHaveLength(2)
  expect(limitedFiles.state().error).toContain("folders.truncated")
})

test("openMedia closes the file handle and rejects with AbortError if cancelled during stat()", async () => {
  const { directory, catalog } = await setup({ "clip.mp4": "0123456789" })
  const video = required(catalog.state().images[0], "video")
  const handle = await promises.open(path.join(directory, "clip.mp4"), "r")
  const originalStat = handle.stat.bind(handle)
  const close = spyOn(handle, "close")
  const controller = new AbortController()
  spyOn(promises, "open").mockResolvedValue(handle)
  spyOn(handle, "stat").mockImplementation(
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Only default stat calls are intercepted.
    (async () => {
      controller.abort()
      return originalStat()
    }) as typeof handle.stat,
  )
  try {
    const error = await expectRejection(catalog.openMedia(video, controller.signal))
    expect(error.name).toBe("AbortError")
    expect(close).toHaveBeenCalled()
  } finally {
    await handle.close()
  }
})

test("does not scan files or directories replaced with escaping symlinks after readdir", async () => {
  const outside = await fixture({ "secret.svg": svg })
  const directory = await fixture({ "replace.svg": svg })
  const nested = path.join(directory, "nested")
  await mkdir(nested)
  await Bun.write(path.join(nested, "inside.svg"), svg)
  const originalReaddir = fs.promises.readdir.bind(fs.promises)
  let replaced = false
  spyOn(promises, "readdir").mockImplementation(
    (async (target: fs.PathLike, options?: unknown) => {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- Preserves the overloaded readdir result.
      const entries = await Reflect.apply(originalReaddir, fs.promises, [target, options])
      if (String(target) === directory && !replaced) {
        replaced = true
        await rename(nested, path.join(outside, "original"))
        await symlink(outside, nested)
        await rm(path.join(directory, "replace.svg"))
        await symlink(path.join(outside, "secret.svg"), path.join(directory, "replace.svg"))
      }
      // eslint-disable-next-line @typescript-eslint/no-unsafe-return -- Delegates to Node readdir.
      return entries
    }) as typeof promises.readdir,
  )
  const catalog = tracked(directory)
  expect(await catalog.refresh()).toBe(true)
  expect(replaced).toBe(true)
  expect(catalog.state().images).toEqual([])
})

test("retargets the root watcher when an alias symlink switches to a new target directory", async () => {
  const directory = await fixture({ "first/one.svg": svg, "second/two.svg": svg })
  const firstTarget = path.join(directory, "first")
  const secondTarget = path.join(directory, "second")
  const alias = path.join(directory, "alias")
  await symlink(firstTarget, alias)

  const watchSpy = spyOn(fs, "watch")
  const catalog = tracked(alias)
  await catalog.refresh()
  expect(catalog.state().images.map((image) => image.title)).toEqual(["one"])
  const firstRootWatcher = watchSpy.mock.results.at(-1)
  await rm(alias)
  await symlink(secondTarget, alias)
  await catalog.refresh()
  expect(catalog.state().images.map((image) => image.title)).toEqual(["two"])
  expect(watchSpy.mock.results.at(-1)?.value).not.toBe(firstRootWatcher?.value)
})

test("retains watcher error emitted during an in-flight scan instead of overwriting it with success", async () => {
  const directory = await fixture({ "slow.svg": svg })
  const watchSpy = spyOn(fs, "watch")
  const statEntered = Promise.withResolvers<undefined>()
  const statGate = Promise.withResolvers<undefined>()
  const originalStat = fs.promises.stat.bind(fs.promises)
  let holdingStat = false
  const statSpy = spyOn(promises, "stat").mockImplementation(
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Intercepts default Stats calls only.
    (async (target: fs.PathLike) => {
      const result = await originalStat(target)
      if (holdingStat && String(target).endsWith("slow.svg")) {
        statEntered.resolve(undefined)
        await statGate.promise
      }
      return result
    }) as typeof promises.stat,
  )
  try {
    const catalog = tracked(directory)
    await catalog.refresh()
    const rootResult = watchSpy.mock.results.at(-1)
    if (!rootResult || rootResult.type !== "return") {
      throw new Error("Expected root watcher")
    }
    holdingStat = true
    const inFlight = catalog.refresh()
    await statEntered.promise
    rootResult.value.emit("error", new Error("Watcher failed mid-scan"))
    statGate.resolve(undefined)
    expect(await inFlight).toBe(false)
    expect(catalog.state().error).toContain("Watcher failed mid-scan")
    expect(catalog.state().folderError).toContain("Watcher failed mid-scan")
  } finally {
    statEntered.resolve(undefined)
    statGate.resolve(undefined)
    statSpy.mockRestore()
    watchSpy.mockRestore()
  }
})

test("keeps canonical identities and same-stem files distinct while watching nested files through an alias", async () => {
  const directory = await fixture({ "images/example.svg": svg, "images/example.png": pixel })
  const folder = path.join(directory, "images")
  const alias = path.join(directory, "alias")
  await mkdir(path.join(folder, "nested"), { recursive: true })
  await symlink(folder, alias)
  const catalog = tracked(alias)
  await catalog.refresh()
  const images = catalog.state().images
  expect(images.map((image) => image.id).sort()).toEqual(
    ["png", "svg"].map((extension) => `file:${encodeURIComponent(path.join(folder, `example.${extension}`))}`),
  )
  expect(images.map((image) => image.title)).toEqual(["example", "example"])
  await Bun.write(path.join(folder, "nested", "new.svg"), svg)
  await catalog.until(() => catalog.state().images.length === 3)
  expect(catalog.state().images.find((image) => image.title === path.join("nested", "new"))?.id).toBe(
    `file:${encodeURIComponent(path.join(folder, "nested", "new.svg"))}`,
  )
})

test("a refresh requested during an active scan includes subsequent filesystem changes", async () => {
  const directory = await fixture()
  const catalog = tracked(directory)
  const first = catalog.refresh()
  await Bun.write(path.join(directory, "new.svg"), svg)
  await Promise.all([first, catalog.refresh()])
  expect(catalog.state().images.map((image) => image.title)).toEqual(["new"])
})

test.each(["root", "ancestor"])("recovers native watching after %s replacement", async (target) => {
  const directory = await fixture({ "parent/images/old.svg": svg })
  const parent = path.join(directory, "parent")
  const folder = path.join(parent, "images")
  const catalog = tracked(folder)
  await catalog.refresh()
  expect(catalog.state().images[0]?.title).toBe("old")
  if (target === "root") {
    await rename(folder, path.join(directory, "retired"))
  } else {
    await rm(parent, { recursive: true })
    await catalog.until(() => Boolean(catalog.state().folderError))
  }
  await mkdir(folder, { recursive: true })
  await Bun.write(path.join(folder, "restored.svg"), svg)
  await catalog.until(() => catalog.state().images[0]?.title === "restored" && catalog.state().error === "")
  expect(catalog.state().error).toBe("")
  await Bun.write(path.join(folder, "new.svg"), svg)
  await catalog.until(() => catalog.state().images.length === 2)
  expect(catalog.state().images.map((image) => image.title).sort()).toEqual(["new", "restored"])
})

test("a refresh requested as a scan finishes includes subsequent filesystem changes", async () => {
  const directory = await fixture({ "first.svg": svg })
  const updated = Promise.withResolvers<boolean>()
  const catalog = tracked(directory, () => {
    if (catalog.state().images.length !== 1) {
      return
    }
    queueMicrotask(() => {
      fs.writeFileSync(path.join(directory, "second.svg"), svg)
      void catalog.refresh().then(updated.resolve, updated.reject)
    })
  })
  await Promise.all([catalog.refresh(), updated.promise])
  expect(catalog.state().images.map((image) => image.title)).toEqual(["first", "second"])
})

test("reattaches watching when a missing folder reappears between observation and scanning", async () => {
  const directory = await fixture({ "restored.svg": svg })
  spyOn(promises, "realpath").mockRejectedValueOnce(
    Object.assign(new Error("Folder was missing during observation"), { code: "ENOENT" }),
  )
  const catalog = tracked(directory)
  expect(await catalog.refresh()).toBe(true)
  expect(catalog.state().error).toBe("")
  expect(catalog.state().images.map((image) => image.title)).toEqual(["restored"])
})

test("reports watcher errors without an automatic retry and recovers on explicit refresh", async () => {
  const directory = await fixture()
  const watchSpy = spyOn(fs, "watch")
  const catalog = tracked(directory)
  await catalog.refresh()
  const calls = watchSpy.mock.calls.length
  const result = watchSpy.mock.results.at(-1)
  if (!result || result.type !== "return") {
    throw new Error("No filesystem watcher was created")
  }
  const closeSpy = spyOn(result.value, "close")
  result.value.emit("error", new Error("Watcher unavailable"))
  expect(closeSpy).toHaveBeenCalled()
  expect(catalog.state().error).toContain("Watcher unavailable")
  expect(watchSpy.mock.calls).toHaveLength(calls)
  expect(await catalog.refresh()).toBe(true)
  expect(catalog.state().error).toBe("")
  const replacement = watchSpy.mock.results.at(-1)
  if (!replacement || replacement.type !== "return") {
    throw new Error("No replacement watcher was created")
  }
  expect(replacement.value).not.toBe(result.value)
  await Bun.write(path.join(directory, "new.svg"), svg)
  // Native events are checked elsewhere; isolate error recovery from OS event timing.
  replacement.value.emit("change", "rename", "new.svg")
  await catalog.until(() => catalog.state().images.length > 0)
  expect(catalog.state().images[0]?.title).toBe("new")
})

test("reports folder failures without repeatedly publishing an unchanged error", async () => {
  const directory = await fixture({ "file.svg": svg })
  const file = path.join(directory, "file.svg")
  let updates = 0
  const catalog = tracked(file, () => {
    updates++
  })
  await catalog.refresh()
  expect(catalog.state().error).toContain(file)
  await catalog.refresh()
  expect(updates).toBe(1)
})

test("uses one absolute folder, including the first legacy configured path", async () => {
  const directory = await fixture()
  for (const invalid of ["relative", [false], []]) {
    expect(() => wallpaperFolder(invalid)).toThrow("folders.invalidPath")
  }
  expect(wallpaperFolder(undefined)).toBe("")
  expect(wallpaperFolder(`${directory}/`)).toBe(directory)
  expect(wallpaperFolder([directory, path.join(directory, "other")])).toBe(directory)
  const home = os.homedir()
  for (const [folder, label] of [
    [path.join(home, "Desktop", "wallpapers"), `~${path.sep}Desktop${path.sep}wallpapers`],
    [home, "~"], [path.join(home, "..", "other-user"), path.join(home, "..", "other-user")], ["", ""],
  ] as const) {
    expect(wallpaperFolderLabel(folder)).toBe(label)
  }
})

test("rejects reads after cancellation and refuses reads or scans after disposal", async () => {
  const { catalog } = await setup({ "image.svg": svg })
  const image = required(catalog.state().images[0], "image")
  await expectRejection(catalog.read(image, AbortSignal.abort()))
  catalog.dispose()
  await expectRejection(catalog.read(image))
  expect(await catalog.refresh()).toBe(false)
})

test("no folder means an empty catalog without watchers or errors", async () => {
  const watchSpy = spyOn(fs, "watch")
  const catalog = tracked(wallpaperFolder(undefined))
  expect(await catalog.refresh()).toBe(true)
  expect(catalog.state()).toEqual({ folder: "", ready: true, images: [], error: "" })
  expect(watchSpy).not.toHaveBeenCalled()
})

function tracked(folder: string, changed: () => void = () => undefined, options?: CatalogOptions) {
  let updated = Promise.withResolvers<undefined>()
  const catalog = track(createCatalog(folder, () => {
    changed()
    updated.resolve(undefined)
    updated = Promise.withResolvers<undefined>()
  }, options))
  return {
    ...catalog,
    async until(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
      const timeout = Promise.withResolvers<never>()
      const timer = setTimeout(() => {
        timeout.reject(new Error(`Timed out waiting for catalog state: ${JSON.stringify(catalog.state())}`))
      }, timeoutMs)
      try {
        while (!predicate()) {
          await Promise.race([updated.promise, timeout.promise])
        }
      } finally {
        clearTimeout(timer)
      }
    },
  }
}

