import { afterEach, expect, jest, test } from "bun:test"
import type { Mutable } from "@opencode/plugin/gui"
import { createRoot } from "solid-js"
import { createStore, produce } from "solid-js/store"
import { createWallpaperMedia, type WallpaperMediaState } from "./media"
import type { WallpaperChoice } from "../shared/model"

type FakeMediaNode = {
  tagName: "VIDEO" | "IFRAME"
  className: string
  tabIndex: number
  inert: boolean
  src: string
  parentElement: FakePanel | null
  isConnected: boolean
  attributes: Map<string, string>
  onloadeddata: (() => void) | null
  onload: (() => void) | null
  onerror: (() => void) | null
  setAttribute(name: string, value: string): void
  removeAttribute(name: string): void
  remove(): void
}

type FakePanel = {
  hidden: boolean
  attributes: Map<string, string>
  children: FakeMediaNode[]
  checkVisibility(): boolean
  getBoundingClientRect(): { height: number }
  setAttribute(name: string, value: string): void
  removeAttribute(name: string): void
  hasAttribute(name: string): boolean
  append(child: FakeMediaNode): void
}

class FakeVideoElement implements FakeMediaNode {
  readonly tagName = "VIDEO" as const
  className = ""
  tabIndex = 0
  inert = false
  autoplay = false
  muted = false
  loop = false
  playsInline = false
  src = ""
  parentElement: FakePanel | null = null
  isConnected = false
  loaded = 0
  paused = false
  attributes = new Map<string, string>()
  onloadeddata: (() => void) | null = null
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value)
  }
  removeAttribute(name: string): void {
    if (name === "src") {
      this.src = ""
    }
    this.attributes.delete(name)
  }
  remove(): void {
    if (this.parentElement) {
      const index = this.parentElement.children.indexOf(this)
      if (index !== -1) {
        this.parentElement.children.splice(index, 1)
      }
    }
    this.parentElement = null
    this.isConnected = false
  }
  play(): Promise<void> {
    this.paused = false
    return Promise.resolve()
  }
  pause(): void {
    this.paused = true
  }
  load(): void {
    this.loaded++
  }
  dispatchEvent(): boolean {
    this.onerror?.()
    return true
  }
}

class FakeIframeElement implements FakeMediaNode {
  readonly tagName = "IFRAME" as const
  className = ""
  tabIndex = 0
  inert = false
  referrerPolicy = ""
  src = ""
  parentElement: FakePanel | null = null
  isConnected = false
  attributes = new Map<string, string>()
  onloadeddata: (() => void) | null = null
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value)
  }
  removeAttribute(name: string): void {
    if (name === "src") {
      this.src = ""
    }
    this.attributes.delete(name)
  }
  remove(): void {
    if (this.parentElement) {
      const index = this.parentElement.children.indexOf(this)
      if (index !== -1) {
        this.parentElement.children.splice(index, 1)
      }
    }
    this.parentElement = null
    this.isConnected = false
  }
}

class FakeElement {
  readonly nodeType = 1
}

function createFakeMediaDom() {
  const original = new Map<string, PropertyDescriptor | undefined>()
  const install = (name: string, value: unknown) => {
    original.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  }

  const created: FakeMediaNode[] = []
  const frames = new Map<number, () => void>()
  let nextFrame = 0
  let disconnectedObservers = 0
  let throwOnResizeObserve = false
  let triggerMutation: (records?: MutationRecord[]) => void = () => undefined
  const windowTarget = new EventTarget()
  const documentTarget = new EventTarget()

  const panel: FakePanel = {
    hidden: false,
    attributes: new Map(),
    children: [],
    checkVisibility: () => true,
    getBoundingClientRect: () => ({ height: 400 }),
    setAttribute(name, value) {
      this.attributes.set(name, value)
    },
    removeAttribute(name) {
      this.attributes.delete(name)
    },
    hasAttribute(name) {
      return this.attributes.has(name)
    },
    append(child) {
      child.parentElement = this
      child.isConnected = true
      this.children.push(child)
    },
  }

  install("HTMLVideoElement", FakeVideoElement)
  install("Element", FakeElement)
  install("document", {
    hidden: false,
    body: {},
    createElement: (tag: string) => {
      const node: FakeMediaNode = tag === "video" ? new FakeVideoElement() : new FakeIframeElement()
      created.push(node)
      return node
    },
    querySelectorAll: () => [panel],
    addEventListener: documentTarget.addEventListener.bind(documentTarget),
    removeEventListener: documentTarget.removeEventListener.bind(documentTarget),
    dispatchEvent: documentTarget.dispatchEvent.bind(documentTarget),
  })
  install("window", {
    addEventListener: windowTarget.addEventListener.bind(windowTarget),
    removeEventListener: windowTarget.removeEventListener.bind(windowTarget),
    dispatchEvent: windowTarget.dispatchEvent.bind(windowTarget),
  })
  install("requestAnimationFrame", (callback: () => void) => {
    const id = ++nextFrame
    frames.set(id, callback)
    return id
  })
  install("cancelAnimationFrame", (id: number) => {
    frames.delete(id)
  })
  install(
    "MutationObserver",
    class {
      constructor(callback: (records: MutationRecord[]) => void) {
        triggerMutation = (records = []) => {
          callback(records)
        }
      }
      observe() {
        return undefined
      }
      disconnect() {
        disconnectedObservers++
      }
    },
  )
  install(
    "ResizeObserver",
    class {
      observe() {
        if (throwOnResizeObserve) {
          throw new Error("ResizeObserver setup failed")
        }
      }
      disconnect() {
        disconnectedObservers++
      }
    },
  )

  return {
    panel,
    created,
    windowTarget,
    documentTarget,
    setThrowOnResizeObserve(enabled: boolean) {
      throwOnResizeObserve = enabled
    },
    triggerMutation() {
      triggerMutation()
    },
    getDisconnectedObservers: () => disconnectedObservers,
    flushFrames() {
      const pending = [...frames.values()]
      frames.clear()
      for (const callback of pending) {
        callback()
      }
    },
    restore() {
      for (const [name, descriptor] of original) {
        if (descriptor) {
          Object.defineProperty(globalThis, name, descriptor)
        } else {
          Reflect.deleteProperty(globalThis, name)
        }
      }
    },
  }
}

let dispose: (() => void) | undefined

afterEach(() => {
  dispose?.()
  dispose = undefined
  jest.useRealTimers()
})

async function flush(): Promise<void> {
  for (let index = 0; index < 4; index++) {
    await Promise.resolve()
  }
}

test("failed decoding is terminal: tears down element and focus events do not remount it", async () => {
  const dom = createFakeMediaDom()
  try {
    const [store] = createStore<{ selected: WallpaperChoice }>({
      selected: { id: "file:broken.mp4", title: "broken", version: "1", kind: "video" },
    })
    const state: WallpaperMediaState = createRoot((cleanup) => {
      dispose = cleanup
      return createWallpaperMedia(() => store.selected, () => Promise.resolve("http://127.0.0.1/video"))
    })
    await flush()
    const video = dom.created[0]
    expect(video).toBeDefined()
    expect(dom.panel.children).toHaveLength(1)
    expect(dom.panel.hasAttribute("data-wallpaper-media")).toBe(true)

    video?.onerror?.()
    expect(state.loading).toBe(false)
    expect(state.url).toBe("")
    expect(state.error).toBe("image.decodeError")
    expect(dom.panel.children).toHaveLength(0)
    expect(dom.panel.hasAttribute("data-wallpaper-media")).toBe(false)
    expect(dom.getDisconnectedObservers()).toBe(2)

    // Focus/blur after failure must never remount the failed element.
    dom.windowTarget.dispatchEvent(new Event("blur"))
    dom.windowTarget.dispatchEvent(new Event("focus"))
    dom.flushFrames()
    expect(dom.panel.children).toHaveLength(0)
    expect(dom.panel.hasAttribute("data-wallpaper-media")).toBe(false)
  } finally {
    dispose?.()
    dispose = undefined
    dom.restore()
  }
})

test("errors occurring after initial successful load still tear down playback", async () => {
  const dom = createFakeMediaDom()
  try {
    const [store] = createStore<{ selected: WallpaperChoice }>({
      selected: { id: "file:loop.mp4", title: "loop", version: "1", kind: "video" },
    })
    const state: WallpaperMediaState = createRoot((cleanup) => {
      dispose = cleanup
      return createWallpaperMedia(() => store.selected, () => Promise.resolve("http://127.0.0.1/video"))
    })
    await flush()
    const video = dom.created[0]
    video?.onloadeddata?.()
    expect(state.loading).toBe(false)
    expect(state.url).toBe("http://127.0.0.1/video")

    video?.onerror?.()
    expect(state.url).toBe("")
    expect(state.error).toBe("image.decodeError")
    expect(dom.panel.children).toHaveLength(0)
    expect(dom.panel.hasAttribute("data-wallpaper-media")).toBe(false)
  } finally {
    dispose?.()
    dispose = undefined
    dom.restore()
  }
})

test("timeout during pending read aborts the signal and ignores late resolution", async () => {
  jest.useFakeTimers()
  const dom = createFakeMediaDom()
  try {
    const pendingRead = Promise.withResolvers<string>()
    let readSignal: AbortSignal | undefined
    const [store] = createStore<{ selected: WallpaperChoice }>({
      selected: { id: "file:slow.mp4", title: "slow", version: "1", kind: "video" },
    })
    const state: WallpaperMediaState = createRoot((cleanup) => {
      dispose = cleanup
      return createWallpaperMedia(
        () => store.selected,
        (_choice, signal) => {
          readSignal = signal
          return pendingRead.promise
        },
        { loadTimeoutMs: 500 },
      )
    })

    expect(state.loading).toBe(true)
    expect(readSignal?.aborted).toBe(false)
    jest.advanceTimersByTime(500)
    expect(readSignal?.aborted).toBe(true)
    expect(state.loading).toBe(false)
    expect(state.url).toBe("")
    expect(state.error).toBe("image.timeoutError")

    // Even if read() resolves late, media must not mount or resurrect.
    pendingRead.resolve("http://127.0.0.1/late")
    await flush()
    expect(dom.created).toHaveLength(0)
    expect(dom.panel.children).toHaveLength(0)
    expect(state.url).toBe("")
    expect(state.error).toBe("image.timeoutError")
  } finally {
    dispose?.()
    dispose = undefined
    dom.restore()
  }
})

test("rolls back partially acquired observers when mount setup throws", async () => {
  const dom = createFakeMediaDom()
  try {
    dom.setThrowOnResizeObserve(true)
    const [store] = createStore<{ selected: WallpaperChoice }>({
      selected: { id: "file:fault.mp4", title: "fault", version: "1", kind: "video" },
    })
    const state: WallpaperMediaState = createRoot((cleanup) => {
      dispose = cleanup
      return createWallpaperMedia(() => store.selected, () => Promise.resolve("http://127.0.0.1/video"))
    })
    await flush()
    expect(state.loading).toBe(false)
    expect(state.url).toBe("")
    expect(state.error).toContain("ResizeObserver setup failed")
    expect(dom.getDisconnectedObservers()).toBe(2)

    // Subsequent mutations or focus events must never resurrect the failed mount.
    dom.triggerMutation()
    dom.windowTarget.dispatchEvent(new Event("blur"))
    dom.windowTarget.dispatchEvent(new Event("focus"))
    dom.flushFrames()
    expect(dom.panel.children).toHaveLength(0)
  } finally {
    dispose?.()
    dispose = undefined
    dom.restore()
  }
})

test("reloads live media when a Solid store mutates wallpaper version in place", async () => {
  const dom = createFakeMediaDom()
  try {
    let reads = 0
    const [store, setStore] = createStore<{ selected: Mutable<WallpaperChoice> }>({
      selected: { id: "file:loop.mp4", title: "loop", version: "1", kind: "video" },
    })
    const state: WallpaperMediaState = createRoot((cleanup) => {
      dispose = cleanup
      return createWallpaperMedia(() => store.selected, (choice) => {
        reads++
        return Promise.resolve(`http://127.0.0.1/video?v=${choice.version}`)
      })
    })
    await flush()
    dom.created[0]?.onloadeddata?.()
    expect(reads).toBe(1)
    expect(state.url).toBe("http://127.0.0.1/video?v=1")

    setStore(
      produce((draft) => {
        draft.selected.version = "2"
      }),
    )
    await flush()
    dom.created[1]?.onloadeddata?.()
    expect(reads).toBe(2)
    expect(state.url).toBe("http://127.0.0.1/video?v=2")
    expect(dom.panel.children).toHaveLength(1)
  } finally {
    dispose?.()
    dispose = undefined
    dom.restore()
  }
})
