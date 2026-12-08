import { expect, test } from "bun:test"
import { alignWallpaperHeaders, wallpaperHeaderGeometry } from "./backdrop"

type FakeHeaderElement = {
  closest: () => FakePanelElement
  getBoundingClientRect: () => { left: number; top: number; width: number; height: number }
  getAttribute: (name: string) => string | null
  hasAttribute: (name: string) => boolean
  setAttribute: (name: string, value: string) => void
  removeAttribute: (name: string) => void
  style: {
    getPropertyValue: (name: string) => string
    getPropertyPriority: (name: string) => string
    setProperty: (name: string, value: string, priority?: string) => void
    removeProperty: (name: string) => void
  }
}

type FakePanelElement = {
  getBoundingClientRect: () => { left: number; top: number; width: number; height: number }
}

function createFakeHeader(
  panel: FakePanelElement,
  isVisible: () => boolean,
  getTop: () => number,
): {
  header: FakeHeaderElement
  attributes: Map<string, string>
  properties: Map<string, { value: string; priority: string }>
} {
  const attributes = new Map<string, string>()
  const properties = new Map<string, { value: string; priority: string }>([
    ["--wallpaper-background-size", { value: "123px", priority: "important" }],
    ["color", { value: "red", priority: "" }],
  ])
  const header: FakeHeaderElement = {
    closest: () => panel,
    getBoundingClientRect: () =>
      isVisible() ? { left: 110, top: getTop(), width: 744, height: 36 } : { left: 0, top: 0, width: 0, height: 0 },
    getAttribute: (name) => attributes.get(name) ?? null,
    hasAttribute: (name) => attributes.has(name),
    setAttribute: (name, value) => {
      attributes.set(name, value)
    },
    removeAttribute: (name) => {
      attributes.delete(name)
    },
    style: {
      getPropertyValue: (name) => properties.get(name)?.value ?? "",
      getPropertyPriority: (name) => properties.get(name)?.priority ?? "",
      setProperty: (name, value, priority = "") => {
        properties.set(name, { value, priority })
      },
      removeProperty: (name) => {
        properties.delete(name)
      },
    },
  }
  return { header, attributes, properties }
}

function createFakeDom() {
  const original = new Map<string, PropertyDescriptor | undefined>()
  const install = (name: string, value: unknown) => {
    original.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  }

  const callbacks = new Map<string, () => void>()
  const frames = new Map<number, () => void>()
  let nextFrame = 0
  let panelVisible = true
  let top = 50
  let headers: FakeHeaderElement[] = []
  let discoveries = 0
  let disconnected = 0
  let watchedAttributes: string[] = []
  let triggerMutation: (records?: MutationRecord[]) => void = () => undefined

  const panel: FakePanelElement = {
    getBoundingClientRect: () =>
      panelVisible
        ? { left: 10, top: 10, width: 1000, height: 600 }
        : { left: 0, top: 0, width: 0, height: 0 },
  }
  const { header, attributes, properties } = createFakeHeader(
    panel,
    () => panelVisible,
    () => top,
  )

  const observed = new Set<unknown>()

  install("document", {
    body: {},
    querySelectorAll: () => {
      discoveries++
      return headers
    },
    addEventListener: (name: string, callback: () => void) => {
      callbacks.set(`document.${name}`, callback)
    },
    removeEventListener: (name: string) => {
      callbacks.delete(`document.${name}`)
    },
  })
  install("window", {
    addEventListener: (name: string, callback: () => void) => {
      callbacks.set(`window.${name}`, callback)
    },
    removeEventListener: (name: string) => {
      callbacks.delete(`window.${name}`)
    },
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
    "ResizeObserver",
    class {
      observe(element: unknown) {
        observed.add(element)
      }
      unobserve(element: unknown) {
        observed.delete(element)
      }
      disconnect() {
        observed.clear()
        disconnected++
      }
    },
  )
  install(
    "MutationObserver",
    class {
      constructor(callback: (records: MutationRecord[]) => void) {
        triggerMutation = (records = []) => {
          callback(records)
        }
      }
      observe(_target: unknown, options?: MutationObserverInit) {
        watchedAttributes = [...(options?.attributeFilter ?? [])]
      }
      disconnect() {
        disconnected++
      }
    },
  )

  return {
    header,
    attributes,
    properties,
    observed,
    callbacks,
    frames,
    setTop(value: number) {
      top = value
    },
    setPanelVisible(visible: boolean) {
      panelVisible = visible
    },
    setHeaders(next: FakeHeaderElement[]) {
      headers = next
    },
    getDiscoveries: () => discoveries,
    getDisconnected: () => disconnected,
    getWatchedAttributes: () => watchedAttributes,
    triggerMutation: () => {
      triggerMutation()
    },
    flush() {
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

test.each([
  ["cover", "1200px 600px", "-200px -50px"],
  ["contain", "1000px 500px", "-100px 0px"],
] as const)("aligns header copies to the panel's centered %s image", (fit, size, position) => {
  expect(
    wallpaperHeaderGeometry(
      { left: 20, top: 40, width: 1000, height: 600 },
      { left: 120, top: 90, width: 744, height: 36 },
      { width: 2000, height: 1000 },
      fit,
    ),
  ).toEqual({
    "--wallpaper-background-size": size,
    "--wallpaper-background-position": position,
  })
})

test("keeps fractional offsets and handles headers partly outside the panel", () => {
  const geometry = wallpaperHeaderGeometry(
    { left: 20.25, top: 40.25, width: 900.5, height: 600.5 },
    { left: 20.25, top: 24.5, width: 900.5, height: 32 },
    { width: 1801, height: 1201 },
    "cover",
  )
  expect(geometry["--wallpaper-background-size"]).toBe("900.5px 600.5px")
  expect(geometry["--wallpaper-background-position"]).toBe("0px 15.75px")
})

test("coalesces layout updates, recovers after panel hide/show, and restores owned properties on cleanup", () => {
  const dom = createFakeDom()
  let stop: (() => void) | undefined
  try {
    dom.setHeaders([dom.header])
    stop = alignWallpaperHeaders({ image: { width: 2000, height: 1000 }, fit: "cover" })
    for (const attribute of ["hidden", "style", "data-active", "class"]) {
      expect(dom.getWatchedAttributes()).toContain(attribute)
    }

    dom.flush()
    expect(dom.attributes.has("data-wallpaper-backed")).toBe(true)
    expect(dom.properties.get("--wallpaper-background-size")?.value).toBe("1200px 600px")
    expect(dom.observed.size).toBe(2)

    dom.setTop(80)
    dom.callbacks.get("document.scroll")?.()
    dom.callbacks.get("document.scroll")?.()
    dom.callbacks.get("window.resize")?.()
    expect(dom.frames.size).toBe(1)
    dom.flush()
    expect(dom.properties.get("--wallpaper-background-position")?.value).toBe("-200px -70px")
    expect(dom.getDiscoveries()).toBe(1)

    // Hide panel (zero dimensions), then restore via visibility mutation.
    dom.setPanelVisible(false)
    dom.triggerMutation()
    dom.flush()
    expect(dom.attributes.has("data-wallpaper-backed")).toBe(false)
    expect(dom.observed.size).toBe(0)

    dom.setPanelVisible(true)
    dom.triggerMutation()
    dom.flush()
    expect(dom.attributes.has("data-wallpaper-backed")).toBe(true)
    expect(dom.properties.get("--wallpaper-background-size")?.value).toBe("1200px 600px")
    expect(dom.observed.size).toBe(2)

    dom.setHeaders([])
    dom.triggerMutation()
    dom.flush()
    expect(dom.attributes.has("data-wallpaper-backed")).toBe(false)
    expect(dom.properties.get("--wallpaper-background-size")).toEqual({ value: "123px", priority: "important" })
    expect(dom.properties.has("--wallpaper-background-position")).toBe(false)

    dom.setHeaders([dom.header])
    dom.triggerMutation()
    dom.flush()
    dom.callbacks.get("document.scroll")?.()
    stop()
    expect(dom.frames.size).toBe(0)
    expect(dom.callbacks.size).toBe(0)
    expect(dom.getDisconnected()).toBe(2)
    expect(dom.attributes.size).toBe(0)
    expect(dom.properties.size).toBe(2)
    expect(dom.properties.get("color")?.value).toBe("red")
  } finally {
    stop?.()
    dom.restore()
  }
})
