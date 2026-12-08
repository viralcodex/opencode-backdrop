// Host DOM selectors targeting OpenCode Desktop v2.2.x - v2.4.x panel and sticky header slots.
// Centralizing these selectors keeps all host-layout assumptions in one place.
export const wallpaperPanels =
  '[data-slot="home-panel"], [data-slot="session-chat-panel"] > .bg-v2-background-bg-base, [data-component="new-session"]'

export const wallpaperHeaders = [
  '[data-slot="home-panel"] .sticky.bg-v2-background-bg-base',
  '[data-slot="session-chat-panel"] [data-session-title] > .bg-v2-background-bg-base',
  '[data-slot="session-chat-panel"] [data-slot="session-location-bar"]',
  '[data-slot="session-chat-panel"] [data-component="collapsed-tool-group"] > [data-component="collapsible"] > [data-slot="collapsible-trigger"][aria-expanded="true"]',
  '[data-slot="session-chat-panel"] :is([data-component="edit-tool"], [data-component="write-tool"], [data-component="apply-patch-tool"]) > [data-component="collapsible"] > [data-slot="collapsible-trigger"]:is([aria-expanded="true"], [data-locked])',
].join(",\n  ")

export const hostLayoutAttributeFilter = [
  "class",
  "style",
  "hidden",
  "data-active",
  "aria-expanded",
  "data-locked",
]

function isOwnWallpaperElement(node: Node | null): boolean {
  if (!(node instanceof Element)) {
    return false
  }
  return (
    node.classList.contains("opencode-wallpaper-media") ||
    node.classList.contains("opencode-wallpaper-outgoing")
  )
}

function isPurelyOwnChildListMutation(record: MutationRecord): boolean {
  const changedNodes = [...record.addedNodes, ...record.removedNodes]
  return changedNodes.length > 0 && changedNodes.every((node) => isOwnWallpaperElement(node))
}

export function isRelevantHostMutation(records: readonly MutationRecord[]): boolean {
  if (records.length === 0) {
    return true
  }
  return records.some((record) => {
    if (isOwnWallpaperElement(record.target)) {
      return false
    }
    if (record.type === "childList" && isPurelyOwnChildListMutation(record)) {
      return false
    }
    return true
  })
}

export function findVisibleWallpaperPanel(): HTMLElement | undefined {
  const panels = [...document.querySelectorAll<HTMLElement>(wallpaperPanels)]
  return panels.findLast((panel) => {
    const visible =
      typeof panel.checkVisibility === "function"
        ? panel.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
        : !panel.hidden
    return visible && panel.getBoundingClientRect().height > 0
  })
}

export function findWallpaperHeaders(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(wallpaperHeaders)]
}

export function findWallpaperLayerTargets(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(`${wallpaperPanels}, ${wallpaperHeaders}`)]
}
