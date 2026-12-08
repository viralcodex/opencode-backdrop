import {
  findWallpaperHeaders,
  hostLayoutAttributeFilter,
  isRelevantHostMutation,
  wallpaperPanels,
} from "./host-dom"
import type { WallpaperFit } from "../shared/preferences"

type Rectangle = Pick<DOMRectReadOnly, "left" | "top" | "width" | "height">

export type HeaderGeometry = {
  "--wallpaper-background-size": string
  "--wallpaper-background-position": string
}

type SavedHeaderStyle = {
  attribute: string | null
  properties: Map<string, { value: string; priority: string }>
}

function formatPx(value: number): string {
  return `${Math.round(value * 1000) / 1000}px`
}

// Paint only a header-sized background, using the panel's image scale and origin.
// Oversized positioned layers would enlarge scroll overflow or clip header actions.
export function wallpaperHeaderGeometry(
  panel: Rectangle,
  header: Rectangle,
  image: { width: number; height: number },
  fit: WallpaperFit,
): HeaderGeometry {
  const scale = fit === "cover"
    ? Math.max(panel.width / image.width, panel.height / image.height)
    : Math.min(panel.width / image.width, panel.height / image.height)
  const width = image.width * scale
  const height = image.height * scale
  const x = (panel.width - width) / 2 - (header.left - panel.left)
  const y = (panel.height - height) / 2 - (header.top - panel.top)
  return {
    "--wallpaper-background-size": `${formatPx(width)} ${formatPx(height)}`,
    "--wallpaper-background-position": `${formatPx(x)} ${formatPx(y)}`,
  }
}

function restoreHeader(element: HTMLElement, state: SavedHeaderStyle): void {
  if (state.attribute === null) {
    element.removeAttribute("data-wallpaper-backed")
  } else {
    element.setAttribute("data-wallpaper-backed", state.attribute)
  }
  for (const [name, property] of state.properties) {
    if (property.value) {
      element.style.setProperty(name, property.value, property.priority)
    } else {
      element.style.removeProperty(name)
    }
  }
}

function snapshotHeaderStyle(element: HTMLElement, geometry: HeaderGeometry): SavedHeaderStyle {
  const properties = new Map<string, { value: string; priority: string }>()
  for (const name of Object.keys(geometry)) {
    properties.set(name, {
      value: element.style.getPropertyValue(name),
      priority: element.style.getPropertyPriority(name),
    })
  }
  return {
    attribute: element.getAttribute("data-wallpaper-backed"),
    properties,
  }
}

function syncResizeObserver(
  resize: ResizeObserver,
  previous: ReadonlySet<Element>,
  next: ReadonlySet<Element>,
): void {
  for (const element of previous) {
    if (!next.has(element)) {
      resize.unobserve(element)
    }
  }
  for (const element of next) {
    if (!previous.has(element)) {
      resize.observe(element)
    }
  }
}

function applyHeaderMeasurements(
  saved: Map<HTMLElement, SavedHeaderStyle>,
  measurements: ReadonlyMap<HTMLElement, HeaderGeometry>,
): void {
  for (const [element, state] of saved) {
    if (!measurements.has(element)) {
      restoreHeader(element, state)
      saved.delete(element)
    }
  }
  for (const [element, geometry] of measurements) {
    if (!saved.has(element)) {
      saved.set(element, snapshotHeaderStyle(element, geometry))
    }
    for (const [name, value] of Object.entries(geometry)) {
      if (element.style.getPropertyValue(name) !== value) {
        element.style.setProperty(name, value)
      }
    }
    if (!element.hasAttribute("data-wallpaper-backed")) {
      element.setAttribute("data-wallpaper-backed", "")
    }
  }
}

function measureHeaderList(
  headers: readonly HTMLElement[],
  options: { image: { width: number; height: number }; fit: WallpaperFit },
): { elements: Set<Element>; measurements: Map<HTMLElement, HeaderGeometry> } {
  const elements = new Set<Element>()
  const panelBounds = new Map<Element, DOMRect>()
  const measurements = new Map<HTMLElement, HeaderGeometry>()
  for (const element of headers) {
    const panel = element.closest<HTMLElement>(wallpaperPanels)
    if (!panel) {
      continue
    }
    const headerRect = element.getBoundingClientRect()
    const panelRect = panelBounds.get(panel) ?? panel.getBoundingClientRect()
    panelBounds.set(panel, panelRect)
    if (!headerRect.width || !headerRect.height || !panelRect.width || !panelRect.height) {
      continue
    }
    elements.add(panel)
    elements.add(element)
    measurements.set(element, wallpaperHeaderGeometry(panelRect, headerRect, options.image, options.fit))
  }
  return { elements, measurements }
}

export function alignWallpaperHeaders(options: {
  image: { width: number; height: number }
  fit: WallpaperFit
}): () => void {
  if (!(options.image.width > 0 && options.image.height > 0)) {
    return () => undefined
  }
  const saved = new Map<HTMLElement, SavedHeaderStyle>()
  let observed = new Set<Element>()
  let frame = 0
  let disposed = false
  let discover = true
  let headers: HTMLElement[] = []

  const schedule = () => {
    if (!disposed && frame === 0) {
      frame = requestAnimationFrame(update)
    }
  }

  const resize = new ResizeObserver(schedule)

  function update(): void {
    frame = 0
    if (disposed) {
      return
    }
    if (discover) {
      headers = findWallpaperHeaders()
      discover = false
    }
    // Batch all DOM measurements before writes to avoid layout thrashing during scrolling.
    const { elements, measurements } = measureHeaderList(headers, options)
    applyHeaderMeasurements(saved, measurements)
    syncResizeObserver(resize, observed, elements)
    observed = elements
  }

  const mutation = new MutationObserver((records) => {
    if (isRelevantHostMutation(records)) {
      discover = true
      schedule()
    }
  })
  mutation.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: hostLayoutAttributeFilter,
  })
  document.addEventListener("scroll", schedule, { capture: true, passive: true })
  window.addEventListener("resize", schedule, { passive: true })
  schedule()

  return () => {
    if (disposed) {
      return
    }
    disposed = true
    cancelAnimationFrame(frame)
    mutation.disconnect()
    resize.disconnect()
    document.removeEventListener("scroll", schedule, true)
    window.removeEventListener("resize", schedule)
    for (const [element, state] of saved) {
      restoreHeader(element, state)
    }
    saved.clear()
    observed.clear()
    headers = []
  }
}
