import { afterEach, expect, mock, spyOn, test } from "bun:test"
import { createRoot, createSignal } from "solid-js"
import { createThumbnailCache } from "./thumbnail-cache"
import type { ThumbnailBlob } from "./image"
import type { WallpaperChoice } from "../shared/model"
import { createWallpaperThumbnail } from "./render"

const file = { id: "file:example.png", title: "example", version: "1" }
const thumbnail = (): ThumbnailBlob => ({ blob: new Blob(["tile"], { type: "image/png" }), width: 32, height: 20 })
const cleanups: (() => void)[] = []
function fixture(...args: Parameters<typeof createThumbnailCache>) {
  const cache = createThumbnailCache(...args)
  cleanups.push(cache.dispose)
  return cache
}
function tile(cache: ReturnType<typeof createThumbnailCache>) {
  return createRoot((dispose) => {
    cleanups.push(dispose)
    const [selected, select] = createSignal<WallpaperChoice>()
    const image = createWallpaperThumbnail(selected, cache)
    select(file)
    return { image, select }
  })
}
afterEach(() => {
  for (const dispose of cleanups.splice(0).reverse()) dispose()
  mock.restore()
})
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

test("shares in-flight thumbnails, ignores closed tiles, and reopens synchronously without another load", async () => {
  let loads = 0
  const pending = Promise.withResolvers<ThumbnailBlob>()
  const cache = fixture(async () => { loads++; return pending.promise })
  const first = cache.acquire(file)
  const second = cache.acquire(file)
  expect(first.ready).toBe(second.ready)
  const rendered = tile(cache)
  rendered.select(undefined)
  first.release()
  pending.resolve(thumbnail())
  const loaded = await second.ready
  expect(rendered.image.url).toBe("")
  second.release()
  expect(cache.peek(file)).toBe(loaded)
  const reopened = cache.acquire({ ...file, title: "renamed label" })
  expect(reopened.value).toBe(loaded)
  expect(await reopened.ready).toBe(loaded)
  expect(tile(cache).image.url).toBe(loaded.url)
  expect(loads).toBe(1)
  reopened.release()
})

test("invalidates changed file versions and changed uploaded content", async () => {
  for (const [before, after] of [
    [{ ...file }, { ...file, version: "2" }],
    [{ ...file, id: "upload:one", image: "first" }, { ...file, id: "upload:one", image: "second" }],
  ]) {
    let loads = 0
    const cache = fixture(async () => { loads++; return thumbnail() })
    const first = cache.acquire(before)
    await first.ready
    first.release()
    const original = { ...before }
    Object.assign(before, after)
    cache.retain([before])
    expect(cache.peek(original)).toBeUndefined()
    const changed = cache.acquire(before)
    await changed.ready
    expect(loads).toBe(2)
    changed.release()
  }
})

test("bounds idle entries and bytes without evicting displayed thumbnails", async () => {
  const revoke = spyOn(URL, "revokeObjectURL")
  for (const limits of [{ maxEntries: 1 }, { maxBytes: 4 }]) {
    const cache = fixture(async () => thumbnail(), limits)
    const first = cache.acquire(file)
    const firstImage = await first.ready
    const secondFile = { ...file, id: "file:other.png" }
    const second = cache.acquire(secondFile)
    await second.ready
    expect(cache.peek(file)).toBe(firstImage)
    first.release()
    second.release()
    expect(cache.peek(file)).toBeUndefined()
    expect(cache.peek(secondFile)).toBeTruthy()
    expect(revoke).toHaveBeenCalledWith(firstImage.url)
  }
})

test("holds retired URLs until leases release, makes release idempotent, and refuses disposed acquisitions", async () => {
  const revoke = spyOn(URL, "revokeObjectURL")
  const cache = fixture(async () => thumbnail())
  const first = cache.acquire(file)
  const loaded = await first.ready
  const changed = cache.acquire({ ...file, version: "2" })
  await changed.ready
  expect(cache.peek(file)).toBeUndefined()
  expect(revoke).not.toHaveBeenCalledWith(loaded.url)
  first.release()
  first.release()
  expect(revoke.mock.calls.filter(([url]) => url === loaded.url)).toHaveLength(1)
  cache.dispose()
  expect(() => cache.acquire(file)).toThrow("Thumbnail cache is disposed.")
  changed.release()
})

test("limits concurrent thumbnail generation", async () => {
  const gates = Array.from({ length: 3 }, () => Promise.withResolvers<ThumbnailBlob>())
  let loads = 0
  const cache = fixture(async () => gates[loads++]!.promise, { concurrency: 1 })
  const leases = gates.map((_, index) => cache.acquire({ ...file, id: `file:${index}.png` }))
  await tick()
  expect(loads).toBe(1)
  for (let index = 0; index < gates.length; index++) {
    gates[index]!.resolve(thumbnail())
    await leases[index]!.ready
    leases[index]!.release()
    await tick()
    expect(loads).toBe(Math.min(index + 2, gates.length))
  }
})

test("allows a new request after failure and cancels late work on plugin shutdown", async () => {
  let loads = 0
  const cache = fixture(async () => {
    if (++loads === 1) throw new Error("image.decodeError")
    return thumbnail()
  })
  const failed = cache.acquire(file)
  const rendered = tile(cache)
  rendered.select(undefined)
  await expect(failed.ready).rejects.toThrow("image.decodeError")
  expect(rendered.image.error).toBe("")
  failed.release()
  const requested = cache.acquire(file)
  await requested.ready
  requested.release()
  expect(loads).toBe(2)

  const pending = Promise.withResolvers<ThumbnailBlob>()
  const signal = new AbortController()
  const create = spyOn(URL, "createObjectURL")
  const stopped = fixture(async () => pending.promise, { signal: signal.signal })
  const lease = stopped.acquire(file)
  const failure = lease.ready.catch((error: unknown) => error)
  await tick()
  signal.abort()
  expect(await failure).toMatchObject({ name: "AbortError" })
  pending.resolve(thumbnail())
  await tick()
  expect(create).not.toHaveBeenCalled()
  expect(stopped.peek(file)).toBeUndefined()
  lease.release()
})
