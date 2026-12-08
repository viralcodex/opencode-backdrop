import { afterEach, expect, mock, spyOn, test } from "bun:test"
import type { Mutable } from "@opencode/plugin/gui"
import { createRoot, createSignal } from "solid-js"
import { createStore, produce } from "solid-js/store"
import type { ThumbnailBlob } from "./image"
import type { WallpaperChoice } from "../shared/model"
import { createWallpaperThumbnail } from "./render"
import { createThumbnailCache } from "./thumbnail-cache"

const file: WallpaperChoice = { id: "file:example.png", title: "example", version: "1" }
const createSampleThumbnail = (): ThumbnailBlob => ({
  blob: new Blob(["tile"], { type: "image/png" }),
  width: 32,
  height: 20,
})
const cleanups: (() => void)[] = []

function createCacheFixture(...args: Parameters<typeof createThumbnailCache>) {
  const cache = createThumbnailCache(...args)
  cleanups.push(() => {
    cache.dispose()
  })
  return cache
}

function createTileFixture(cache: ReturnType<typeof createThumbnailCache>) {
  return createRoot((dispose) => {
    cleanups.push(dispose)
    const [selected, select] = createSignal<WallpaperChoice | undefined>()
    const image = createWallpaperThumbnail(selected, cache)
    select(file)
    return { image, select }
  })
}

afterEach(() => {
  for (const dispose of cleanups.splice(0).reverse()) {
    dispose()
  }
  mock.restore()
})

const tick = () =>
  new Promise<void>((resolve) => {
    setImmediate(resolve)
  })

test("shares in-flight thumbnails, ignores closed tiles, and reopens synchronously without another load", async () => {
  let loads = 0
  const pending = Promise.withResolvers<ThumbnailBlob>()
  const cache = createCacheFixture(() => {
    loads++
    return pending.promise
  })
  const first = cache.acquire(file)
  const second = cache.acquire(file)
  expect(first.ready).toBe(second.ready)
  const rendered = createTileFixture(cache)
  rendered.select(undefined)
  first.release()
  pending.resolve(createSampleThumbnail())
  const loaded = await second.ready
  expect(rendered.image.url).toBe("")
  second.release()
  expect(cache.peek(file)).toBe(loaded)
  const reopened = cache.acquire({ ...file, title: "renamed label" })
  expect(reopened.value).toBe(loaded)
  expect(await reopened.ready).toBe(loaded)
  expect(createTileFixture(cache).image.url).toBe(loaded.url)
  expect(loads).toBe(1)
  reopened.release()
})

test("invalidates cached thumbnails when nested poster versions mutate in place in a Solid store", async () => {
  let loads = 0
  const cache = createCacheFixture(() => {
    loads++
    return Promise.resolve(createSampleThumbnail())
  })
  const [store, setStore] = createStore<{ choice: Mutable<WallpaperChoice> }>({
    choice: {
      id: "file:pond.html",
      title: "Pond",
      version: "1",
      kind: "html",
      poster: { id: "file:pond.poster.png", version: "1" },
    },
  })
  const rendered = createRoot((dispose) => {
    cleanups.push(dispose)
    return createWallpaperThumbnail(() => store.choice, cache)
  })
  await tick()
  const initialUrl = rendered.url
  expect(initialUrl).not.toBe("")
  expect(loads).toBe(1)

  setStore(
    produce((draft) => {
      if (draft.choice.poster) {
        draft.choice.poster.version = "2"
      }
    }),
  )
  await tick()
  expect(loads).toBe(2)
  expect(rendered.url).not.toBe(initialUrl)
})

test("invalidates changed file versions and changed uploaded content", async () => {
  const cases: readonly [WallpaperChoice, WallpaperChoice][] = [
    [{ ...file }, { ...file, version: "2" }],
    [
      { ...file, id: "upload:one", image: "first" },
      { ...file, id: "upload:one", image: "second" },
    ],
  ]
  for (const [before, after] of cases) {
    let loads = 0
    const cache = createCacheFixture(() => {
      loads++
      return Promise.resolve(createSampleThumbnail())
    })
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
    const cache = createCacheFixture(() => Promise.resolve(createSampleThumbnail()), limits)
    const first = cache.acquire(file)
    const firstImage = await first.ready
    const secondFile: WallpaperChoice = { ...file, id: "file:other.png" }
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
  const cache = createCacheFixture(() => Promise.resolve(createSampleThumbnail()))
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
  const cache = createCacheFixture(
    () => {
      const gate = gates[loads++]
      if (!gate) {
        throw new Error("Unexpected extra thumbnail load")
      }
      return gate.promise
    },
    { concurrency: 1 },
  )
  const leases = gates.map((_, index) => cache.acquire({ ...file, id: `file:${index}.png` }))
  await tick()
  expect(loads).toBe(1)
  for (let index = 0; index < gates.length; index++) {
    const gate = gates[index]
    const lease = leases[index]
    if (!gate || !lease) {
      throw new Error("Expected gate and lease")
    }
    gate.resolve(createSampleThumbnail())
    await lease.ready
    lease.release()
    await tick()
    expect(loads).toBe(Math.min(index + 2, gates.length))
  }
})

test("allows a new request after failure and cancels late work on plugin shutdown", async () => {
  let loads = 0
  const cache = createCacheFixture(() => {
    if (++loads === 1) {
      return Promise.reject(new Error("image.decodeError"))
    }
    return Promise.resolve(createSampleThumbnail())
  })
  const failed = cache.acquire(file)
  const rendered = createTileFixture(cache)
  rendered.select(undefined)
  const failedError = await failed.ready.catch((error: unknown) => error)
  expect(failedError).toBeInstanceOf(Error)
  expect(failedError instanceof Error ? failedError.message : "").toContain("image.decodeError")
  expect(rendered.image.error).toBe("")
  failed.release()
  const requested = cache.acquire(file)
  await requested.ready
  requested.release()
  expect(loads).toBe(2)

  const pending = Promise.withResolvers<ThumbnailBlob>()
  const signal = new AbortController()
  const create = spyOn(URL, "createObjectURL")
  const stopped = createCacheFixture(() => pending.promise, { signal: signal.signal })
  const lease = stopped.acquire(file)
  const failure = lease.ready.catch((error: unknown) => error)
  await tick()
  signal.abort()
  expect(await failure).toMatchObject({ name: "AbortError" })
  pending.resolve(createSampleThumbnail())
  await tick()
  expect(create).not.toHaveBeenCalled()
  expect(stopped.peek(file)).toBeUndefined()
  lease.release()
})
