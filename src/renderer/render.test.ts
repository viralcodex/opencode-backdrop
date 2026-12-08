import { afterEach, expect, jest, mock, spyOn, test } from "bun:test"
import { batch, createMemo, createRenderEffect, createRoot, createSignal } from "solid-js"
import type { WallpaperChoice } from "../shared/model"
import { createWallpaperImage, createWallpaperVisibility } from "./render"

const oneByOnePng =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aIOsAAAAASUVORK5CYII="
const data = oneByOnePng
const originalImage = Object.getOwnPropertyDescriptor(globalThis, "Image")
let dispose: (() => void) | undefined
let decodes: { resolve: () => void; reject: () => void }[]
let urls: string[]
let revoked: string[]

function requireDecode(index: number) {
  const decode = decodes.at(index)
  if (!decode) {
    throw new Error(`Expected decode request at index ${index}`)
  }
  return decode
}

function createHarness(duration = 0, animateVisibility = false) {
  decodes = []
  urls = []
  revoked = []
  Object.defineProperty(globalThis, "Image", {
    configurable: true,
    value: class {
      src = ""
      naturalWidth = 1000
      naturalHeight = 600
      decode() {
        return new Promise<void>((resolve, reject) => {
          decodes.push({
            resolve,
            reject: () => {
              reject(new Error("bad image"))
            },
          })
        })
      }
    },
  })
  spyOn(URL, "createObjectURL").mockImplementation(() => {
    const url = `blob:test-${urls.length}`
    urls.push(url)
    return url
  })
  spyOn(URL, "revokeObjectURL").mockImplementation((url) => {
    revoked.push(url)
  })

  const state = createRoot((cleanup) => {
    dispose = cleanup
    const [selected, setSelected] = createSignal<WallpaperChoice | undefined>()
    const [enabled, setEnabled] = createSignal(false)
    const [motion, setReducedMotion] = createSignal(false)
    const [hasLoadedImage, setHasLoadedImage] = createSignal(false)

    const visibility = animateVisibility
      ? createWallpaperVisibility(enabled, hasLoadedImage, motion)
      : undefined
    const source = visibility
      ? createMemo(() => (enabled() ? selected() : undefined))
      : selected
    const image = createWallpaperImage(source, () => Promise.resolve(data), {
      transition: () => duration,
      holdWhile: () => (visibility ? !enabled() && visibility.enabled() : false),
    })

    createRenderEffect(() => {
      setHasLoadedImage(image.url.length > 0)
    })

    const select = (choice: WallpaperChoice | undefined) => {
      if (!visibility) {
        setSelected(choice)
        return
      }
      batch(() => {
        if (choice) {
          setSelected(choice)
        }
        setEnabled(Boolean(choice))
      })
    }

    return { image, select, setEnabled, setReducedMotion, visibility }
  })

  const choose = (id: string) => {
    state.select({ id, title: id, version: "1", image: data })
  }
  const load = async (id: string) => {
    choose(id)
    requireDecode(-1).resolve()
    await flush()
  }
  return { ...state, choose, load }
}

afterEach(() => {
  dispose?.()
  dispose = undefined
  jest.useRealTimers()
  mock.restore()
  if (originalImage) {
    Object.defineProperty(globalThis, "Image", originalImage)
  } else {
    Reflect.deleteProperty(globalThis, "Image")
  }
})

async function flush(): Promise<void> {
  for (let index = 0; index < 4; index++) {
    await Promise.resolve()
  }
}

test("keeps the current frame during reads and decoding, then releases it for an instant switch", async () => {
  const harness = createHarness()
  await harness.load("a")
  harness.choose("b")
  expect(harness.image.loading).toBe(true)
  expect(harness.image.url).toBe("blob:test-0")
  expect(revoked).toEqual([])
  requireDecode(1).resolve()
  await flush()
  expect(harness.image).toMatchObject({ url: "blob:test-1", previous: undefined })
  expect(revoked).toEqual(["blob:test-0"])
})

test("retains outgoing URLs until fades finish and releases every frame on cleanup", async () => {
  jest.useFakeTimers()
  const harness = createHarness(800)
  await harness.load("a")
  await harness.load("b")
  expect(harness.image.previous?.url).toBe("blob:test-0")
  expect(harness.image.transition).toBe(800)
  expect(revoked).toEqual([])
  jest.advanceTimersByTime(800)
  expect(harness.image.previous).toBeUndefined()
  expect(revoked).toEqual(["blob:test-0"])
  await harness.load("c")
  dispose?.()
  dispose = undefined
  expect(revoked.sort()).toEqual(["blob:test-0", "blob:test-1", "blob:test-2"])
  expect(jest.getTimerCount()).toBe(0)
})

test("preserves the last readable image on failure and clears it when its source is removed", async () => {
  const harness = createHarness()
  await harness.load("a")
  harness.choose("b")
  requireDecode(1).reject()
  await flush()
  expect(harness.image).toMatchObject({ url: "blob:test-0", error: "image.decodeError", loading: false })
  harness.select(undefined)
  expect(harness.image).toMatchObject({ url: "", width: 0 })
  expect(revoked.sort()).toEqual(["blob:test-0", "blob:test-1"])
})

test("aborts rapid selections and revokes frames cancelled or disposed in the commit microtask gap", async () => {
  const harness = createHarness(800)
  harness.choose("a")
  harness.choose("b")
  requireDecode(1).resolve()
  await flush()
  requireDecode(0).resolve()
  await flush()
  expect(harness.image).toMatchObject({ url: "blob:test-1", previous: undefined, error: "" })
  expect(revoked).toContain("blob:test-0")

  // Schedule cancellation inside the exact microtask after decodeWallpaperChoice() resolves
  // (after decodeWallpaper's final throwIfAborted()), right before createWallpaperImage's .then() commits.
  harness.choose("c")
  requireDecode(2).resolve()
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  harness.select(undefined)
  await flush()
  expect(harness.image.url).toBe("")
  expect(harness.image.choice).toBeUndefined()
  expect(harness.image.error).toBe("")
  expect(revoked).toContain("blob:test-2")

  // Repeat for owner disposal in the exact same commit gap.
  harness.choose("d")
  requireDecode(3).resolve()
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  dispose?.()
  dispose = undefined
  await flush()
  expect(revoked).toContain("blob:test-3")
})

test("holds the decoded wallpaper through off fades, reverses quick toggles, and cancels pending image changes", async () => {
  jest.useFakeTimers()
  const harness = createHarness(0, true)
  harness.choose("a")
  expect(harness.visibility?.fade()).toBeUndefined()
  requireDecode(0).resolve()
  await flush()
  expect(harness.visibility?.fade()?.show).toBe(true)
  jest.advanceTimersByTime(800)

  harness.select(undefined)
  expect(harness.visibility?.fade()?.show).toBe(false)
  expect(harness.image.url).toBe("blob:test-0")
  jest.advanceTimersByTime(400)

  harness.setEnabled(true)
  expect(harness.visibility?.fade()?.show).toBe(true)
  expect(decodes).toHaveLength(1)
  jest.advanceTimersByTime(800)
  expect(revoked).toEqual([])

  harness.choose("b")
  harness.select(undefined)
  expect(decodes).toHaveLength(2)
  requireDecode(1).resolve()
  await flush()
  expect(harness.image.choice?.id).toBe("a")
  jest.advanceTimersByTime(799)
  expect(harness.image.url).toBe("blob:test-0")
  jest.advanceTimersByTime(1)
  expect(harness.image.url).toBe("")
  expect(revoked.sort()).toEqual(["blob:test-0", "blob:test-1"])
  expect(jest.getTimerCount()).toBe(0)

  await harness.load("a")
  harness.setReducedMotion(true)
  expect(harness.visibility?.fade()).toBeUndefined()
  harness.select(undefined)
  expect(harness.image.url).toBe("")
  expect(jest.getTimerCount()).toBe(0)
})
