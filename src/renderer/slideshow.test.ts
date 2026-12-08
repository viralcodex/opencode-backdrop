import { afterEach, expect, jest, test } from "bun:test"
import { batch, createRoot, createSignal } from "solid-js"
import { createStore } from "solid-js/store"
import type { WallpaperChoice } from "../shared/model"
import { initial } from "../shared/preferences"
import { createWallpaperSlideshow } from "./slideshow"

const choiceA: WallpaperChoice = { id: "a", title: "a", version: "1" }
const choiceB: WallpaperChoice = { id: "b", title: "b", version: "1" }
const choiceC: WallpaperChoice = { id: "c", title: "c", version: "1" }
const choices: readonly WallpaperChoice[] = [choiceA, choiceB, choiceC]
let dispose: (() => void) | undefined

afterEach(() => {
  dispose?.()
  dispose = undefined
  jest.useRealTimers()
})

function createHarness() {
  jest.useFakeTimers()
  return createRoot((cleanup) => {
    dispose = cleanup
    const [settings, update] = createStore({ ...initial, enabled: true, preset: "a", slideshow: true, duration: 5 })
    const [images, setImages] = createSignal(choices)
    const [ready, setReady] = createSignal(true)
    const slideshow = createWallpaperSlideshow(() => settings, images, ready)
    return { ...slideshow, settings, update, setImages, setReady }
  })
}

test("cycles the gallery in order and wraps without rewriting the saved selection", () => {
  const harness = createHarness()
  for (const id of ["b", "c", "a"]) {
    jest.advanceTimersByTime(4999)
    expect(harness.selected()?.id).not.toBe(id)
    jest.advanceTimersByTime(1)
    expect(harness.selected()?.id).toBe(id)
    expect(harness.settings.preset).toBe("a")
  }
  harness.setImages([])
  expect(harness.selected()).toBeUndefined()
  expect(jest.getTimerCount()).toBe(0)
})

test("pauses during loading or transitions and stops for static, disabled, or single-image galleries", () => {
  const harness = createHarness()
  jest.advanceTimersByTime(4000)
  harness.setReady(false)
  jest.advanceTimersByTime(10000)
  expect(harness.selected()?.id).toBe("a")
  harness.setReady(true)
  jest.advanceTimersByTime(4999)
  expect(harness.selected()?.id).toBe("a")
  jest.advanceTimersByTime(1)
  expect(harness.selected()?.id).toBe("b")
  harness.update("slideshow", false)
  jest.advanceTimersByTime(10000)
  expect(harness.selected()?.id).toBe("a")
  expect(jest.getTimerCount()).toBe(0)
  harness.update({ slideshow: true, enabled: false })
  expect(harness.selected()).toBeUndefined()
  expect(jest.getTimerCount()).toBe(0)
  harness.update("enabled", true)
  harness.setImages([choiceA])
  expect(jest.getTimerCount()).toBe(0)
})

test("restarts on manual selections and duration changes, recovers from removal, and clears timers on cleanup", () => {
  const harness = createHarness()
  jest.advanceTimersByTime(5000)
  jest.advanceTimersByTime(4000)
  batch(() => {
    harness.reset()
    harness.update("preset", "b")
  })
  jest.advanceTimersByTime(4999)
  expect(harness.selected()?.id).toBe("b")
  jest.advanceTimersByTime(1)
  expect(harness.selected()?.id).toBe("c")
  harness.reset()
  expect(harness.selected()?.id).toBe("b")
  harness.update("preset", "c")
  jest.advanceTimersByTime(4000)
  harness.update("duration", 10)
  jest.advanceTimersByTime(9999)
  expect(harness.selected()?.id).toBe("c")
  jest.advanceTimersByTime(1)
  expect(harness.selected()?.id).toBe("a")
  harness.setImages([choiceB])
  expect(harness.selected()?.id).toBe("b")
  harness.setImages(choices)
  expect(jest.getTimerCount()).toBe(1)
  dispose?.()
  dispose = undefined
  expect(jest.getTimerCount()).toBe(0)
})
