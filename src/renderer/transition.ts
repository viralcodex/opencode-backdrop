import { wallpaperHeaderGeometry } from "./backdrop"
import { findWallpaperLayerTargets, wallpaperPanels } from "./host-dom"
import type { WallpaperFit } from "../shared/preferences"
import type { WallpaperFrame } from "./render"

export const wallpaperTransitionStyle = `
  .opencode-wallpaper-outgoing {
    position: absolute;
    inset: 0;
    z-index: -101;
    pointer-events: none;
    background-repeat: no-repeat;
    background-color: var(--v2-background-bg-base);
    background-clip: padding-box;
    border-radius: inherit;
    filter: var(--wallpaper-filter, none);
  }
`

export interface WallpaperVisibilityAnimation {
  fade(show: boolean, duration: number): void
  clear(): void
}

export function createWallpaperVisibilityAnimation(): WallpaperVisibilityAnimation {
  let animations: Animation[] = []

  function clear(): void {
    for (const animation of animations) {
      animation.cancel()
    }
    animations = []
  }

  return {
    fade(show: boolean, duration: number): void {
      const reversing = animations.length > 0
      const layers = findWallpaperLayerTargets().flatMap((element) =>
        ["::before", "::after"].map((pseudoElement) => {
          let opacity = show ? 0 : 1
          if (reversing) {
            opacity = Number(getComputedStyle(element, pseudoElement).opacity)
          }
          return { element, pseudoElement, opacity }
        }),
      )
      clear()
      animations = layers.map(({ element, pseudoElement, opacity }) =>
        element.animate(
          [{ opacity }, { opacity: show ? 1 : 0 }],
          { duration, easing: "ease-in-out", fill: "forwards", pseudoElement },
        ),
      )
    },
    clear,
  }
}

type OutgoingLayer = {
  element: HTMLElement
  layer: HTMLDivElement
  animation: Animation
}

// Keep tint and the interface still. Only the incoming image pseudo-element fades.
export function fadeWallpaper(
  previous: WallpaperFrame,
  fit: WallpaperFit,
  duration: number,
  reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches,
): () => void {
  if (reducedMotion) {
    return () => undefined
  }
  const layers: OutgoingLayer[] = []
  let frame = 0

  const update = () => {
    frame = 0
    for (const { element, layer } of layers) {
      const panel = element.matches(wallpaperPanels) ? undefined : element.closest<HTMLElement>(wallpaperPanels)
      if (!panel) {
        layer.style.backgroundSize = fit
        layer.style.backgroundPosition = "center"
        continue
      }
      const geometry = wallpaperHeaderGeometry(
        panel.getBoundingClientRect(),
        element.getBoundingClientRect(),
        previous,
        fit,
      )
      layer.style.backgroundSize = geometry["--wallpaper-background-size"]
      layer.style.backgroundPosition = geometry["--wallpaper-background-position"]
    }
  }

  const schedule = () => {
    if (frame === 0) {
      frame = requestAnimationFrame(update)
    }
  }

  for (const element of findWallpaperLayerTargets()) {
    const layer = document.createElement("div")
    layer.className = "opencode-wallpaper-outgoing"
    layer.setAttribute("aria-hidden", "true")
    layer.style.backgroundImage = `url(${JSON.stringify(previous.url)})`
    element.append(layer)
    const animation = element.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration,
      easing: "ease-in-out",
      pseudoElement: "::before",
    })
    layers.push({ element, layer, animation })
  }

  update()
  document.addEventListener("scroll", schedule, { capture: true, passive: true })
  window.addEventListener("resize", schedule, { passive: true })

  return () => {
    cancelAnimationFrame(frame)
    document.removeEventListener("scroll", schedule, true)
    window.removeEventListener("resize", schedule)
    for (const { layer, animation } of layers) {
      animation.cancel()
      layer.remove()
    }
  }
}
