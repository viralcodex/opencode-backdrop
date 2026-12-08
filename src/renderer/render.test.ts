import { afterEach, expect, jest, mock, spyOn, test } from "bun:test"
import { batch, createMemo, createRoot, createSignal } from "solid-js"
import type { WallpaperChoice } from "../shared/model"
import { createWallpaperImage, createWallpaperVisibility } from "./render"

const data = "data:image/png;base64,YWJj"
const originalImage = Object.getOwnPropertyDescriptor(globalThis, "Image")
let dispose: (() => void) | undefined
let decodes: { resolve: () => void; reject: () => void }[]
let urls: string[]
let revoked: string[]

function fixture(duration = 0, animateVisibility = false) {
  decodes = []
  urls = []
  revoked = []
  Object.defineProperty(globalThis, "Image", { configurable: true, value: class {
    src = ""
    naturalWidth = 1000
    naturalHeight = 600
    decode() {
      return new Promise<void>((resolve, reject) => decodes.push({ resolve, reject: () => reject(new Error("bad image")) }))
    }
  } })
  spyOn(URL, "createObjectURL").mockImplementation(() => { const url = `blob:test-${urls.length}`; urls.push(url); return url })
  spyOn(URL, "revokeObjectURL").mockImplementation((url) => { revoked.push(url) })
  const state = createRoot((cleanup) => {
    dispose = cleanup
    let image!: ReturnType<typeof createWallpaperImage>
    const [selected, setSelected] = createSignal<WallpaperChoice>()
    const [enabled, updateEnabled] = createSignal(false)
    const [motion, updateMotion] = createSignal(false)
    const visibility = animateVisibility ? createWallpaperVisibility(enabled, () => !!image.url, motion) : undefined
    const source = visibility ? createMemo<WallpaperChoice | undefined>(() => enabled() ? selected() : visibility?.enabled() ? image.choice : undefined) : selected
    const select = (choice: WallpaperChoice | undefined) => {
      if (!visibility) { setSelected(choice); return }
      batch(() => { if (choice) setSelected(choice); updateEnabled(!!choice) })
    }
    image = createWallpaperImage(source, async () => data, () => duration)
    return { image, select, setEnabled: updateEnabled, setReducedMotion: updateMotion, visibility }
  })
  const choose = (id: string) => state.select({ id, title: id, version: "1", image: data })
  const load = async (id: string) => { choose(id); decodes.at(-1)!.resolve(); await flush() }
  return { ...state, choose, load }
}

afterEach(() => {
  dispose?.()
  dispose = undefined
  jest.useRealTimers()
  mock.restore()
  if (originalImage) Object.defineProperty(globalThis, "Image", originalImage)
  else Reflect.deleteProperty(globalThis, "Image")
})

const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() }

test("keeps the current frame during reads and decoding, then releases it for an instant switch", async () => {
  const f = fixture()
  await f.load("a")
  f.choose("b")
  expect(f.image.loading).toBe(true)
  expect(f.image.url).toBe("blob:test-0")
  expect(revoked).toEqual([])
  decodes[1].resolve()
  await flush()
  expect(f.image).toMatchObject({ url: "blob:test-1", previous: undefined })
  expect(revoked).toEqual(["blob:test-0"])
})

test("retains outgoing URLs until fades finish and releases every frame on cleanup", async () => {
  jest.useFakeTimers()
  const f = fixture(800)
  await f.load("a")
  await f.load("b")
  expect(f.image.previous?.url).toBe("blob:test-0")
  expect(f.image.transition).toBe(800)
  expect(revoked).toEqual([])
  jest.advanceTimersByTime(800)
  expect(f.image.previous).toBeUndefined()
  expect(revoked).toEqual(["blob:test-0"])
  await f.load("c")
  dispose?.()
  dispose = undefined
  expect(revoked.sort()).toEqual(["blob:test-0", "blob:test-1", "blob:test-2"])
  expect(jest.getTimerCount()).toBe(0)
})

test("preserves the last readable image on failure and clears it when its source is removed", async () => {
  const f = fixture()
  await f.load("a")
  f.choose("b")
  decodes[1].reject()
  await flush()
  expect(f.image).toMatchObject({ url: "blob:test-0", error: "image.decodeError", loading: false })
  f.select(undefined)
  expect(f.image).toMatchObject({ url: "", width: 0 })
  expect(revoked.sort()).toEqual(["blob:test-0", "blob:test-1"])
})

test("aborts rapid selections without letting stale decodes replace the current frame", async () => {
  const f = fixture(800)
  f.choose("a")
  f.choose("b")
  decodes[1].resolve()
  await flush()
  decodes[0].resolve()
  await flush()
  expect(f.image).toMatchObject({ url: "blob:test-1", previous: undefined, error: "" })
  expect(revoked).toContain("blob:test-0")
})

test("holds the decoded wallpaper through off fades, reverses quick toggles, and cancels pending image changes", async () => {
  jest.useFakeTimers()
  const f = fixture(0, true)
  f.choose("a")
  expect(f.visibility?.fade()).toBeUndefined()
  decodes[0].resolve()
  await flush()
  expect(f.visibility?.fade()?.show).toBe(true)
  jest.advanceTimersByTime(800)
  f.select(undefined)
  expect(f.visibility?.fade()?.show).toBe(false)
  expect(f.image.url).toBe("blob:test-0")
  jest.advanceTimersByTime(400)
  f.setEnabled(true)
  expect(f.visibility?.fade()?.show).toBe(true)
  expect(decodes).toHaveLength(1)
  jest.advanceTimersByTime(800)
  expect(revoked).toEqual([])
  f.choose("b")
  f.select(undefined)
  expect(decodes).toHaveLength(2)
  decodes[1].resolve()
  await flush()
  expect(f.image.choice?.id).toBe("a")
  jest.advanceTimersByTime(799)
  expect(f.image.url).toBe("blob:test-0")
  jest.advanceTimersByTime(1)
  expect(f.image.url).toBe("")
  expect(revoked.sort()).toEqual(["blob:test-0", "blob:test-1"])
  expect(jest.getTimerCount()).toBe(0)
  await f.load("a")
  f.setReducedMotion(true)
  expect(f.visibility?.fade()).toBeUndefined()
  f.select(undefined)
  expect(f.image.url).toBe("")
  expect(jest.getTimerCount()).toBe(0)
})
