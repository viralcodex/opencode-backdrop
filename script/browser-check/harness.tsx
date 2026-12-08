import type { Command, Mutable, SettingsPage, SetupContext } from "@opencode/plugin/gui"
import * as sdk from "@opencode/plugin/gui"
import * as effectModule from "effect"
import * as solidJs from "solid-js"
import { createRoot, createSignal, getOwner, runWithOwner, Show, type JSX } from "solid-js"
import * as solidStore from "solid-js/store"
import { createStore, produce } from "solid-js/store"
import * as solidWeb from "solid-js/web"
import { render } from "solid-js/web"
import { loadBuiltGui } from "@wallpaper-built-gui"
import type { Wallpaper } from "../../src/shared/contract"
import type { WallpaperPluginDefinition } from "../../src/shared/definition"
import { createWallpaperMedia, videoThumbnailBlob, type WallpaperMediaState } from "../../src/renderer/media"
import { initial, type WallpaperPreferences } from "../../src/shared/preferences"
import { WallpaperPreview } from "../../src/renderer/ui/preview"
import {
  assert,
  decodeBase64Bytes,
  delay,
  DETERMINISTIC_WEBM_BASE64,
  find,
  findButton,
  findIframe,
  findInput,
  findVideo,
  ONE_BY_ONE_PNG_BASE64,
  ONE_BY_ONE_PNG_DATA_URL,
  pressKey,
  setControlValue,
  waitFor,
} from "./fixtures"

type SandboxReport = {
  wallpaperSandbox: true
  parentBlocked: boolean
  storageBlocked: boolean
  fetchBlocked: boolean
}

type FrameReport = {
  wallpaperFrame: true
  stopped?: boolean
}

type MountedView = {
  host: HTMLDivElement
  dispose: () => void
}

type MutablePreferences = Mutable<WallpaperPreferences>
type MutableWallpaper = Mutable<typeof Wallpaper.Type>

type BuiltPluginHarness = {
  panel: HTMLElement
  header: HTMLElement
  preferences: MutablePreferences
  setPreference: <K extends keyof MutablePreferences>(field: K, value: MutablePreferences[K]) => void
  choices: MutableWallpaper[]
  videoURL: string
  htmlSource: string
  isolated: SandboxReport[]
  frames: FrameReport[]
  commands: Command[]
  getReads(): number
  getRefreshed(): number
  getOpenedSettings(): string
  getSettingsPage(): SettingsPage | undefined
  rules(): string
  changePreference<K extends keyof MutablePreferences>(
    field: K,
    value: MutablePreferences[K],
    condition: () => unknown,
    stage: string,
  ): Promise<void>
  disposeScope(): void
  cleanup(): void
}

function mountView(view: () => JSX.Element, className = ""): MountedView {
  const host = document.createElement("div")
  host.className = className
  document.body.append(host)
  const dispose = render(view, host)
  return {
    host,
    dispose() {
      dispose()
      host.remove()
    },
  }
}

function getProperty(value: unknown, key: string): unknown {
  if (!value || typeof value !== "object" || !(key in value)) {
    return undefined
  }
  return Reflect.get(value, key)
}

function isSandboxReport(value: unknown): value is SandboxReport {
  return (
    getProperty(value, "wallpaperSandbox") === true &&
    typeof getProperty(value, "parentBlocked") === "boolean" &&
    typeof getProperty(value, "storageBlocked") === "boolean" &&
    typeof getProperty(value, "fetchBlocked") === "boolean"
  )
}

function isFrameReport(value: unknown): value is FrameReport {
  return getProperty(value, "wallpaperFrame") === true
}

function isSettingsPage(value: unknown): value is SettingsPage {
  return typeof getProperty(value, "id") === "string" && typeof getProperty(value, "render") === "function"
}

function isCommand(value: unknown): value is Command {
  return typeof getProperty(value, "id") === "string" && typeof getProperty(value, "run") === "function"
}

function createFakeUi(): SetupContext<WallpaperPluginDefinition>["ui"] {
  const ui = {
    Button(props: { disabled?: boolean; onClick?: () => void; children?: JSX.Element }) {
      return (
        <button
          type="button"
          disabled={props.disabled}
          onClick={() => {
            props.onClick?.()
          }}
        >
          {props.children}
        </button>
      )
    },
    Dialog(props: { title?: string; children?: JSX.Element; footer?: JSX.Element }) {
      return (
        <div role="dialog" aria-label={props.title}>
          {props.children}
          {props.footer}
        </div>
      )
    },
    SettingsLayout(props: { children?: JSX.Element }) {
      return <>{props.children}</>
    },
    SettingsSection(props: { children?: JSX.Element }) {
      return <>{props.children}</>
    },
    SettingsRow(props: { id?: string; title?: JSX.Element; description?: JSX.Element; children?: JSX.Element }) {
      return (
        <div data-component="settings-row" data-action={props.id}>
          <div data-slot="settings-row-copy">
            {props.title}
            {props.description}
          </div>
          <div data-slot="settings-row-control">{props.children}</div>
        </div>
      )
    },
    Switch(props: { label?: string; checked?: boolean; disabled?: boolean; onChange?: (value: boolean) => void }) {
      return (
        <input
          type="checkbox"
          aria-label={props.label}
          checked={props.checked}
          disabled={props.disabled}
          onChange={(event) => {
            props.onChange?.(event.currentTarget.checked)
          }}
        />
      )
    },
    Select(props: {
      label?: string
      value?: string
      options: readonly { value: string; label: string }[]
      onChange?: (value: string) => void
    }) {
      return (
        <select
          aria-label={props.label}
          value={props.value}
          onChange={(event) => {
            props.onChange?.(event.currentTarget.value)
          }}
        >
          <solidJs.For each={props.options}>
            {(option) => <option value={option.value}>{option.label}</option>}
          </solidJs.For>
        </select>
      )
    },
  }
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Harness UI subset for browser checks.
  return ui as unknown as SetupContext<WallpaperPluginDefinition>["ui"]
}

function buildFakePluginContext(options: {
  preferences: MutablePreferences
  updatePreferences: ReturnType<typeof createStore<MutablePreferences>>[1]
  choices: MutableWallpaper[]
  videoURL: string
  htmlSource: string
  onRead: () => void
  onRefresh: () => void
  onOpenSettings: (id: string) => void
  onAddCommand: (command: Command) => void
  onSetSettingsPage: (page: SettingsPage) => void
  onDialogMounted: (view: MountedView | undefined) => void
}) {
  return {
    signal: new AbortController().signal,
    desktop: {},
    stores: {
      preferences: {
        get value() {
          return options.preferences
        },
        update(mutate: (draft: MutablePreferences) => undefined) {
          options.updatePreferences(produce(mutate))
        },
      },
    },
    main: () => ({
      refresh: () => {
        options.onRefresh()
        return Promise.resolve(true)
      },
      state: () => ({ folder: "", ready: true, images: options.choices, error: "" }),
      read: () => {
        options.onRead()
        return Promise.resolve(ONE_BY_ONE_PNG_DATA_URL)
      },
      source: (choice: { id: string }) =>
        Promise.resolve(choice.id === "file:html" ? options.htmlSource : options.videoURL),
    }),
    t: (key: string) => key,
    toast: {
      show: () => ({
        dismiss() {
          return undefined
        },
      }),
    },
    add(type: unknown, item: unknown) {
      if (type === sdk.Command && typeof item === "function") {
        const produced: unknown = Reflect.apply(item, undefined, [])
        if (isCommand(produced)) {
          options.onAddCommand(produced)
        }
      } else if (type === sdk.SettingsPage && isSettingsPage(item)) {
        options.onSetSettingsPage(item)
      }
      return () => undefined
    },
    layout: {
      settings(id: string) {
        options.onOpenSettings(id)
      },
    },
    ui: createFakeUi(),
    dialogs: {
      open(factory: (dialog: { close: () => void }) => JSX.Element) {
        let view: MountedView | undefined
        view = mountView(() =>
          factory({
            close() {
              view?.dispose()
              view = undefined
              options.onDialogMounted(undefined)
            },
          }),
        )
        options.onDialogMounted(view)
      },
    },
  }
}

function createHarness(
  videoURL: string,
  htmlSource: string,
  initialPreset = "file:first",
): BuiltPluginHarness {
  const panel = find('[data-slot="home-panel"]')
  assert(panel, "Home panel fixture is missing")
  const header = find(".sticky.bg-v2-background-bg-base", panel)
  assert(header, "Sticky header fixture is missing")
  panel.hidden = false

  const [preferences, updatePreferences] = createStore<MutablePreferences>({
    ...initial,
    images: [],
    enabled: true,
    preset: initialPreset,
  })
  const [choices] = createStore<MutableWallpaper[]>([
    { id: "file:first", title: "first", version: "1" },
    { id: "file:second", title: "second", version: "1" },
    { id: "file:html", title: "Pond", version: "1", kind: "html" },
    { id: "file:video", title: "Video", version: "1", kind: "video" },
  ])

  const isolated: SandboxReport[] = []
  const frames: FrameReport[] = []
  const onMessage = (event: MessageEvent<unknown>) => {
    if (isSandboxReport(event.data)) {
      isolated.push(event.data)
    }
    if (isFrameReport(event.data)) {
      frames.push(event.data)
    }
  }
  window.addEventListener("message", onMessage)

  let reads = 0
  let refreshed = 0
  let openedSettings = ""
  let dialogView: MountedView | undefined
  let settingsPage: SettingsPage | undefined
  const commands: Command[] = []

  const fakeContext = buildFakePluginContext({
    preferences,
    updatePreferences,
    choices,
    videoURL,
    htmlSource,
    onRead: () => {
      reads++
    },
    onRefresh: () => {
      refreshed++
    },
    onOpenSettings: (id) => {
      openedSettings = id
    },
    onAddCommand: (command) => {
      commands.push(command)
    },
    onSetSettingsPage: (page) => {
      settingsPage = page
    },
    onDialogMounted: (view) => {
      dialogView = view
    },
  })

  const sharedModules = new Map<string, unknown>([
    ["@opencode/plugin/gui", { ...sdk, usePlugin: () => fakeContext }],
    ["effect", effectModule],
    ["solid-js", solidJs],
    ["solid-js/web", solidWeb],
    ["solid-js/store", solidStore],
  ])

  const loaded = loadBuiltGui((name) => {
    if (sharedModules.has(name)) {
      return sharedModules.get(name)
    }
    if (name.startsWith("node:")) {
      return {}
    }
    throw new Error(`Unexpected GUI runtime module: ${name}`)
  })

  const scope = createRoot((dispose) => ({ dispose, owner: getOwner() }))
  runWithOwner(scope.owner, () => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Fake SetupContext for browser checks.
    loaded.default.setup?.(fakeContext as unknown as SetupContext<WallpaperPluginDefinition>)
  })

  const rules = () => document.head.querySelector('[data-wallpaper-style="image"]')?.textContent ?? ""
  const setPreference = <K extends keyof MutablePreferences>(field: K, value: MutablePreferences[K]) => {
    updatePreferences(
      produce((draft) => {
        draft[field] = value
      }),
    )
  }

  return {
    panel,
    header,
    preferences,
    setPreference,
    choices,
    videoURL,
    htmlSource,
    isolated,
    frames,
    commands,
    getReads: () => reads,
    getRefreshed: () => refreshed,
    getOpenedSettings: () => openedSettings,
    getSettingsPage: () => settingsPage,
    rules,
    changePreference(field, value, condition, stage) {
      setPreference(field, value)
      return waitFor(condition, stage)
    },
    disposeScope() {
      scope.dispose()
    },
    cleanup() {
      dialogView?.dispose()
      scope.dispose()
      panel.hidden = false
      window.removeEventListener("message", onMessage)
    },
  }
}

async function withHarness(
  videoURL: string,
  htmlSource: string,
  initialPreset: string,
  body: (harness: BuiltPluginHarness) => Promise<void>,
): Promise<void> {
  const harness = createHarness(videoURL, htmlSource, initialPreset)
  try {
    await body(harness)
  } finally {
    harness.cleanup()
  }
}

async function testVideoThumbnailExtraction(videoURL: string): Promise<void> {
  const thumb = await videoThumbnailBlob(videoURL, new AbortController().signal)
  assert(thumb.width === 32 && thumb.height === 32 && thumb.blob.size > 0, "Video thumbnails must decode into still frames")
  let cancelled = false
  try {
    await videoThumbnailBlob(videoURL, AbortSignal.abort())
  } catch {
    cancelled = true
  }
  assert(cancelled, "Cancelled video thumbnail requests must reject")
}

async function testStaticSwitchingAndHeaderAlignment(harness: BuiltPluginHarness): Promise<void> {
  await waitFor(() => harness.rules().includes("--wallpaper-image: url("), "initial loading")
  assert(harness.getReads() === 1, "Built GUI setup must read its selected wallpaper")
  assert(
    getComputedStyle(harness.panel, "::before").backgroundImage.startsWith('url("blob:'),
    "Built GUI setup must paint its decoded image",
  )
  assert(document.head.querySelectorAll("[data-wallpaper-style]").length === 3, "Styles must attach to document.head")
  assert(getComputedStyle(harness.panel, "::before").content === '""', "Wallpaper canvas rules must be active")

  // Verify real sticky header alignment on BOTH home and session chat panels (including tool headers & hide/show).
  await waitFor(() => harness.header.hasAttribute("data-wallpaper-backed"), "initial sticky header alignment")
  harness.panel.hidden = true
  await waitFor(() => !harness.header.hasAttribute("data-wallpaper-backed"), "hidden panel removes header backing")
  harness.panel.hidden = false
  await waitFor(() => harness.header.hasAttribute("data-wallpaper-backed"), "restored panel realigns sticky header")

  const sessionChat = find('[data-slot="session-chat-panel"]')
  const locationBar = find('[data-slot="session-location-bar"]')
  const toolTrigger = find('[data-slot="collapsible-trigger"]')
  assert(sessionChat && locationBar && toolTrigger, "Session chat header fixtures missing")
  sessionChat.hidden = false
  await waitFor(
    () => locationBar.hasAttribute("data-wallpaper-backed") && toolTrigger.hasAttribute("data-wallpaper-backed"),
    "session chat and tool header alignment",
  )
  sessionChat.hidden = true

  const firstRules = harness.rules()
  await harness.changePreference(
    "preset",
    "file:second",
    () => harness.rules().includes("--wallpaper-image: url(") && harness.rules() !== firstRules,
    "image replacement",
  )
  assert(harness.getReads() === 2, "Built GUI setup must read a replacement wallpaper")

  await harness.changePreference("enabled", false, () => harness.rules() === "", "disabling")
  assert(getComputedStyle(harness.panel, "::before").content === "none", "Disabling must withdraw wallpaper paint")

  await harness.changePreference("enabled", true, () => harness.rules().includes("--wallpaper-image: url("), "re-enabling")
}

async function testVideoPlaybackAndRoutes(harness: BuiltPluginHarness): Promise<void> {
  await waitFor(() => (findVideo(harness.panel)?.readyState ?? 0) >= 2, "video playback")
  const video = findVideo(harness.panel)
  assert(video, "Video element must mount inside active panel")
  assert(video.muted && video.loop && video.autoplay && video.playsInline, "Videos must be muted, looping, inline, autoplaying")
  assert(
    video.inert && video.tabIndex === -1 && video.getAttribute("aria-hidden") === "true",
    "Background media must stay out of input and accessibility trees",
  )
  assert(getComputedStyle(video).pointerEvents === "none", "Background media must not intercept clicks")
  assert(
    getComputedStyle(video).zIndex === "-100" && getComputedStyle(harness.panel, "::after").zIndex === "-99",
    "Theme tint must stay above live media",
  )
  assert(harness.rules().includes("--wallpaper-image: none"), "Video playback must replace static image layer")

  await waitFor(() => video.currentTime > 0, "muted autoplay")
  window.dispatchEvent(new FocusEvent("blur"))
  video.pause()
  window.dispatchEvent(new FocusEvent("focus"))
  await waitFor(() => !video.paused, "video focus recovery")

  const session = document.createElement("div")
  session.dataset["component"] = "new-session"
  session.style.cssText = "width:400px;height:200px"
  document.body.append(session)
  try {
    harness.panel.hidden = true
    await waitFor(() => video.parentElement === session, "route replacement")
    assert(
      !harness.panel.hasAttribute("data-wallpaper-media") && session.hasAttribute("data-wallpaper-media"),
      "Media markers must follow the visible panel",
    )
    session.hidden = true
    await waitFor(() => !video.isConnected && video.paused, "hidden panel playback suspension")
    harness.panel.hidden = false
    await waitFor(() => video.parentElement === harness.panel, "route restoration")
  } finally {
    harness.panel.hidden = false
    session.remove()
  }

  await harness.changePreference("preset", "file:first", () => harness.rules().includes("--wallpaper-image: url("), "video to static")
  assert(!video.isConnected && !video.hasAttribute("src"), "Replacing live media must stop and release the previous video")
}

async function verifyHtmlRecoveryMode(
  harness: BuiltPluginHarness,
  iframe: HTMLIFrameElement,
  srcChanges: MutationObserver,
  mode: "focus" | "visibility" | "both",
): Promise<void> {
  iframe.contentWindow?.postMessage("stop-wallpaper", "*")
  await waitFor(() => harness.frames.at(-1)?.stopped === true, `interrupted HTML animation (${mode})`)
  const loads = harness.isolated.length
  const ticks = harness.frames.length
  if (mode !== "visibility") {
    window.dispatchEvent(new FocusEvent("blur"))
  }
  if (mode === "focus") {
    window.dispatchEvent(new FocusEvent("focus"))
  } else {
    Object.defineProperty(document, "hidden", { configurable: true, value: true })
    document.dispatchEvent(new Event("visibilitychange"))
    if (mode === "both") {
      srcChanges.takeRecords()
      window.dispatchEvent(new FocusEvent("focus"))
      assert(srcChanges.takeRecords().length === 0, "Hidden HTML must not restart before app returns")
    }
    Object.defineProperty(document, "hidden", { configurable: true, value: false })
    document.dispatchEvent(new Event("visibilitychange"))
    Reflect.deleteProperty(document, "hidden")
  }
  await waitFor(
    () => harness.isolated.length === loads + 1 && harness.frames.length > ticks && !harness.frames.at(-1)?.stopped,
    `HTML interruption recovery (${mode})`,
  )
  assert(
    findIframe(harness.panel) === iframe && harness.preferences.preset === "file:html",
    "Recovering HTML must keep frame, sandbox, and wallpaper selection",
  )
  window.dispatchEvent(new FocusEvent("focus"))
  await delay(50)
  assert(harness.isolated.length === loads + 1, "Repeated focus without interruption must not reload HTML")
}

async function testHtmlSandboxAndRecovery(harness: BuiltPluginHarness): Promise<void> {
  await waitFor(() => harness.isolated.length > 0, "HTML sandbox execution")
  const iframe = findIframe(harness.panel)
  assert(iframe?.getAttribute("sandbox") === "allow-scripts", "HTML wallpapers must use sandbox='allow-scripts'")
  assert(Boolean(iframe.getAttribute("csp")?.includes("default-src 'none'")), "HTML iframe must carry CSP enforcement attribute")
  assert(
    iframe.inert && iframe.tabIndex === -1 && iframe.referrerPolicy === "no-referrer",
    "HTML backgrounds must remain non-interactive and omit referrers",
  )
  const firstReport = harness.isolated[0]
  assert(
    firstReport?.parentBlocked && firstReport.storageBlocked && firstReport.fetchBlocked,
    "HTML must not read host, storage, or fetch external assets",
  )

  await waitFor(() => harness.frames.length > 0, "HTML animation")
  const srcChanges = new MutationObserver(() => undefined)
  srcChanges.observe(iframe, { attributes: true, attributeFilter: ["src"] })
  try {
    for (const mode of ["focus", "visibility", "both"] as const) {
      await verifyHtmlRecoveryMode(harness, iframe, srcChanges, mode)
    }
  } finally {
    Reflect.deleteProperty(document, "hidden")
    srcChanges.disconnect()
  }

  const [previewing, setPreviewing] = createSignal(false)
  const htmlChoice = harness.choices[2]
  assert(htmlChoice, "HTML choice fixture missing")
  const previewView = mountView(
    () => (
      <Show when={previewing()}>
        <WallpaperPreview choice={htmlChoice} read={() => Promise.resolve(harness.htmlSource)} />
      </Show>
    ),
    "opencode-wallpaper-thumbnail",
  )
  try {
    assert(!findIframe(previewView.host), "Live previews must not load until hovered or focused")
    const previewLoads = harness.isolated.length
    setPreviewing(true)
    await waitFor(() => harness.isolated.length > previewLoads, "live preview")
    assert(
      harness.preferences.preset === "file:html" && findIframe(harness.panel) === iframe,
      "Previewing must not change active wallpaper",
    )
    const previewFrame = findIframe(previewView.host)
    assert(previewFrame, "Preview iframe must mount")
    setPreviewing(false)
    assert(!previewFrame.isConnected && !previewFrame.hasAttribute("src"), "Leaving tile must dispose live preview")
  } finally {
    previewView.dispose()
  }

  await harness.changePreference(
    "enabled",
    false,
    () => !find(".opencode-wallpaper-media", harness.panel) && harness.rules() === "",
    "live disabling",
  )
  assert(!iframe.hasAttribute("src") && !harness.panel.hasAttribute("data-wallpaper-media"), "Disabling must release HTML")
  const enabledLoads = harness.isolated.length
  await harness.changePreference("enabled", true, () => harness.isolated.length > enabledLoads, "live re-enabling")
  await harness.changePreference("preset", "file:first", () => harness.rules().includes("--wallpaper-image: url("), "live to static")
  assert(!find(".opencode-wallpaper-media", harness.panel), "Switching to still image must dispose live playback")
}

function getActiveOption(search: HTMLInputElement): HTMLElement | null {
  const activeId = search.getAttribute("aria-activedescendant")
  return activeId ? document.getElementById(activeId) : null
}

function verifyPickerKeyboardAndSearch(
  dialogElement: HTMLElement,
  search: HTMLInputElement,
  harness: BuiltPluginHarness,
): void {
  pressKey(search, "ArrowUp")
  assert(getActiveOption(search)?.getAttribute("aria-label") === "Video", "ArrowUp must wrap from first to last")
  pressKey(search, "ArrowDown", { ctrlKey: true })
  pressKey(search, "ArrowDown", { isComposing: true })
  assert(getActiveOption(search)?.getAttribute("aria-label") === "Video", "Modified and composing keys must not navigate")
  pressKey(search, "ArrowDown")
  assert(getActiveOption(search)?.getAttribute("aria-label") === "first", "ArrowDown must wrap from last to first")

  setControlValue(search, " PD ", "input")
  assert(
    getActiveOption(search)?.getAttribute("aria-label") === "Pond" &&
      getActiveOption(search)?.getAttribute("aria-description") === "image.live",
    "Picker search must match case-insensitive subsequences and label live choices",
  )

  setControlValue(search, "not present", "input")
  pressKey(search, "Enter")
  assert(
    find('[role="status"]', dialogElement) && !search.hasAttribute("aria-activedescendant"),
    "Empty search must announce no results without selecting",
  )
  assert(harness.preferences.preset === "file:first", "Empty search must keep previous preset")
}

async function testPickerDialog(harness: BuiltPluginHarness): Promise<void> {
  await waitFor(() => harness.rules().includes("--wallpaper-image: url("), "initial load before picker")
  const command = harness.commands.find((entry) => entry.id === "choose")
  assert(command?.slash?.name === "wallpaper", "Wallpaper picker must register as /wallpaper slash command")
  await command.run()
  assert(harness.getRefreshed() === 1, "Opening picker must refresh catalog")

  const dialog = () => find('[role="dialog"]')
  const dialogElement = dialog()
  assert(dialogElement, "Picker dialog must open")
  const search = findInput('[role="combobox"]', dialogElement)
  assert(search, "Picker search input missing")
  const choiceRow = find(".opencode-wallpaper-picker-choice", dialogElement)
  assert(choiceRow && getComputedStyle(choiceRow).display === "block", "Built GUI must attach picker CSS")

  assert(document.activeElement === search && getActiveOption(search)?.getAttribute("aria-label") === "first", "Picker must focus search")
  const controlsId = search.getAttribute("aria-controls")
  assert(controlsId && document.getElementById(controlsId)?.getAttribute("role") === "listbox", "Combobox must control listbox")

  verifyPickerKeyboardAndSearch(dialogElement, search, harness)

  setControlValue(search, "", "input")
  const last = find('[role="option"]:last-child', dialogElement)
  assert(last, "Last picker option missing")
  last.dispatchEvent(new PointerEvent("pointermove", { bubbles: true }))
  assert(getActiveOption(search) === last, "Pointer movement must update active picker option")
  last.focus()
  pressKey(last, "ArrowUp")
  assert(
    document.activeElement === getActiveOption(search) && getActiveOption(search)?.getAttribute("aria-label") === "Pond",
    "Arrow navigation from list must move focus with active option",
  )

  search.focus()
  setControlValue(search, "sec", "input")
  pressKey(search, "Enter")
  assert(!dialog() && harness.preferences.enabled, "Enter must close picker and enable wallpaper")
  const selectedAfterEnter: string = harness.preferences.preset
  assert(selectedAfterEnter === "file:second", "Enter must select matching wallpaper")

  await verifyPickerFooter(harness, command)
}

async function verifyPickerFooter(harness: BuiltPluginHarness, command: Command): Promise<void> {
  await command.run()
  const reopened = find('[role="dialog"]')
  assert(reopened, "Picker must reopen")
  const footer = find(".opencode-wallpaper-picker-footer", reopened)
  assert(footer, "Picker footer missing")
  const footerButtons = [...footer.querySelectorAll("button")]
  const toggleButton = footerButtons[0]
  const settingsButton = footerButtons[1]
  assert(toggleButton && settingsButton, "Picker footer buttons missing")

  toggleButton.click()
  const enabledAfterOff: boolean = harness.preferences.enabled
  assert(Boolean(find('[role="dialog"]')) && !enabledAfterOff, "Toggle off keeps picker open")
  toggleButton.click()
  const enabledAfterOn: boolean = harness.preferences.enabled
  assert(enabledAfterOn, "Picker toggle must re-enable wallpaper")
  settingsButton.click()
  assert(!find('[role="dialog"]') && harness.getOpenedSettings() === "wallpaper", "Settings button opens settings")
}

function verifyGalleryExpansion(settingsHost: HTMLElement): HTMLElement {
  const gallery = find(".opencode-wallpaper-gallery", settingsHost)
  const toggle = findButton(".opencode-wallpaper-gallery-toggle-button", settingsHost)
  assert(gallery && toggle, "Gallery and toggle button missing")
  const collapsedLabel: string | null = toggle.textContent
  assert(toggle.getAttribute("aria-expanded") === "false" && collapsedLabel === "gallery.showMore", "Collapsed label mismatch")
  const controlsId = toggle.getAttribute("aria-controls")
  assert(controlsId && document.getElementById(controlsId) === gallery, "Gallery toggle must identify gallery")
  assert(toggle.parentElement && getComputedStyle(toggle.parentElement).display === "flex", "Gallery toggle CSS must apply")
  assert(gallery.children.length === 2 && Boolean(find(".opencode-wallpaper-add", gallery)), "Collapsed gallery count mismatch")

  toggle.click()
  const childCount = () => gallery.children.length
  const expandedLabel: string | null = toggle.textContent
  assert(toggle.getAttribute("aria-expanded") === "true" && expandedLabel === "gallery.showLess", "Expanded label mismatch")
  assert(childCount() === 5, "Expanded gallery must show all 4 wallpapers + add tile")
  toggle.click()
  assert(childCount() === 2 && toggle.getAttribute("aria-expanded") === "false", "Show less must collapse gallery")
  toggle.click()
  return gallery
}

function verifySettingsControls(harness: BuiltPluginHarness, settingsHost: HTMLElement): void {
  const findControl = (name: string) =>
    settingsHost.querySelector<HTMLInputElement | HTMLSelectElement>(`:is(input, select)[aria-label="${name}.title"]`)

  for (const [name, value] of [
    ["tint", 0],
    ["brightness", 150],
  ] as const) {
    const range = findControl(name)
    assert(range instanceof HTMLInputElement, `Range control missing: ${name}`)
    const output = range.parentElement ? range.parentElement.querySelector("output") : null
    assert(output, `Range output missing: ${name}`)
    setControlValue(range, value, "input")
    assert(harness.preferences[name] === value && output.textContent === `${value}%`, `Range input must update ${name}`)
    harness.setPreference(name, initial[name])
    assert(range.value === String(initial[name]) && output.textContent === `${initial[name]}%`, `External update for ${name}`)
  }

  assert(!findControl("duration") && !findControl("transition"), "Slideshow options must hide when disabled")
  const slideshow = findControl("slideshow")
  assert(slideshow instanceof HTMLInputElement, "Slideshow switch missing")
  slideshow.click()

  for (const [name, values] of [
    ["fit", ["cover", "contain"]],
    ["transition", ["none", "fade"]],
  ] as const) {
    const select = findControl(name)
    assert(select instanceof HTMLSelectElement, `Select control missing: ${name}`)
    assert(
      JSON.stringify([...select.options].map((option) => option.value)) === JSON.stringify(values),
      `Select choices mismatch for ${name}`,
    )
    const alternate = values.find((option) => option !== select.value)
    assert(alternate, `Alternate choice missing for ${name}`)
    setControlValue(select, alternate)
    assert(harness.preferences[name] === select.value, `Select change must persist for ${name}`)
  }

  const duration = findControl("duration")
  assert(duration instanceof HTMLInputElement, "Duration input missing")
  for (const [value, expected] of [
    [5, 5],
    [86400, 86400],
    [4, 86400],
    [86401, 86400],
    [5.5, 86400],
    ["", 86400],
  ] as const) {
    setControlValue(duration, value)
    assert(
      harness.preferences.duration === expected && duration.value === String(expected),
      `Duration validation failed for ${String(value)}`,
    )
  }
  slideshow.click()
  assert(!findControl("duration") && !findControl("transition"), "Disabling slideshow must hide dependent controls")
}

async function verifyUploadCancellation(
  harness: BuiltPluginHarness,
  settingsHost: HTMLElement,
  selectedTile: HTMLButtonElement,
): Promise<void> {
  const originalFileReader = window.FileReader
  let startedUpload = false
  let aborted = 0
  try {
    window.FileReader = class extends originalFileReader {
      override readAsDataURL(): void {
        startedUpload = true
      }
      override abort(): void {
        aborted++
        const event = new Event("abort")
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Synthetic abort event.
        this.onabort?.(event as ProgressEvent<FileReader>)
      }
    }

    const fileInput = findInput('input[type="file"]', settingsHost)
    assert(fileInput, "File input missing")
    const transfer = new DataTransfer()
    transfer.items.add(new File([decodeBase64Bytes(ONE_BY_ONE_PNG_BASE64)], "new.png", { type: "image/png" }))
    fileInput.files = transfer.files
    fileInput.dispatchEvent(new Event("change", { bubbles: true }))
    await waitFor(() => startedUpload, "pending upload")
    const addButton = findButton(".opencode-wallpaper-add", settingsHost)
    const isInputDisabled = () => fileInput.disabled
    assert(isInputDisabled() && addButton?.getAttribute("aria-busy") === "true", "Pending upload must disable controls")
    selectedTile.click()
    await Promise.resolve()
    assert(
      aborted === 1 && !isInputDisabled() && harness.preferences.images.length === 0,
      "Selecting a tile must abort pending upload cleanly",
    )
  } finally {
    window.FileReader = originalFileReader
  }
}

async function testSettingsPageAndCleanup(harness: BuiltPluginHarness): Promise<void> {
  await waitFor(() => harness.rules().includes("--wallpaper-image: url("), "initial load before settings")
  const settingsPage = harness.getSettingsPage()
  const command = harness.commands.find((entry) => entry.id === "choose")
  assert(settingsPage && command, "Settings page and command must register")
  const settingsView = mountView(() => settingsPage.render({}))
  const settingsHost = settingsView.host
  try {
    settingsHost.style.width = "320px"
    await waitFor(() => find(".opencode-wallpaper-gallery-toggle-button", settingsHost), "collapsed settings gallery")
    const gallery = verifyGalleryExpansion(settingsHost)
    const selectedTile = findButton('[aria-pressed="true"]', settingsHost)
    assert(selectedTile, "Selected gallery tile missing")

    verifySettingsControls(harness, settingsHost)
    await verifyUploadCancellation(harness, settingsHost, selectedTile)

    await command.run()
    const dialog = find('[role="dialog"]')
    const choice = dialog ? find(".opencode-wallpaper-picker-choice", dialog) : null
    const row = find('[data-action="wallpaper-preset"]', settingsHost)
    const section = find(".opencode-wallpaper-gallery-section", settingsHost)
    const liveIcon = gallery.querySelector<SVGElement>(".opencode-wallpaper-live-icon")
    const caption = liveIcon?.parentElement
    assert(choice && row && section && caption?.firstElementChild && liveIcon, "Expected settings layout elements")

    selectedTile.focus()
    assert(
      selectedTile.matches(":focus-visible") &&
        getComputedStyle(selectedTile).outlineWidth === "2px" &&
        getComputedStyle(selectedTile).outlineOffset === "2px",
      "Focused selected gallery tile must keep 2px keyboard outline",
    )
    assert(getComputedStyle(caption).display === "flex", "Captions must keep live icons beside titles")
    const titleBounds = caption.firstElementChild.getBoundingClientRect()
    const iconBounds = liveIcon.getBoundingClientRect()
    assert(iconBounds.left >= titleBounds.right && iconBounds.top < titleBounds.bottom, "Live icons must stay on title row")
    assert(getComputedStyle(choice).display === "block", "Picker choices must not run inline")
    assert(getComputedStyle(row).flexDirection === "column", "Gallery row must stack heading and controls")
    assert(getComputedStyle(section).display === "grid", "Gallery section CSS must apply")
    assert(section.getBoundingClientRect().width >= row.getBoundingClientRect().width - 1, "Gallery must span full width")

    harness.disposeScope()
    window.dispatchEvent(new FocusEvent("blur"))
    window.dispatchEvent(new FocusEvent("focus"))
    await delay(50)
    assert(!find(".opencode-wallpaper-media"), "Disposal must release every media element")
    assert(document.head.querySelectorAll("[data-wallpaper-style]").length === 0, "Disposal must remove owned styles")
    assert(getComputedStyle(choice).display !== "block", "Disposal must restore native picker styling")
  } finally {
    settingsView.dispose()
  }
}

async function testMediaLifecycleEdgeCases(videoURL: string, htmlSource: string): Promise<void> {
  const panel = find('[data-slot="home-panel"]')
  assert(panel, "Home panel fixture missing")

  const pending = Promise.withResolvers<string>()
  const cancelledRead = Promise.withResolvers<string>()
  const mediaHandle = createRoot((dispose) => {
    const [selection, select] = createSignal<typeof Wallpaper.Type | undefined>()
    createWallpaperMedia(selection, (choice) => {
      if (choice.id === "stale") {
        return pending.promise
      }
      if (choice.id === "cancelled") {
        return cancelledRead.promise
      }
      return Promise.resolve(htmlSource)
    })
    return { select, dispose }
  })
  try {
    mediaHandle.select({ id: "stale", title: "Stale", version: "1", kind: "video" })
    mediaHandle.select({ id: "current", title: "Current", version: "1", kind: "html" })
    await waitFor(() => findIframe(panel), "rapid media selection")
    const currentMedia = findIframe(panel)
    mediaHandle.select({ id: "current", title: "Current", version: "1", kind: "html", poster: { id: "poster", version: "2" } })
    pending.resolve(videoURL)
    await delay(50)
    assert(findIframe(panel) === currentMedia && !findVideo(panel), "Stale reads and poster changes must not replace playback")
    mediaHandle.select({ id: "cancelled", title: "Cancelled", version: "1", kind: "video" })
    mediaHandle.dispose()
    cancelledRead.resolve(videoURL)
    await delay(50)
    assert(!find(".opencode-wallpaper-media"), "Disposing during pending read must prevent late mounts")
  } finally {
    mediaHandle.dispose()
  }

  const invalidVideoURL = URL.createObjectURL(new Blob(["not-a-valid-video"], { type: "video/webm" }))
  let edgeDispose: (() => void) | undefined
  try {
    let mediaReadCount = 0
    const [store, setStore] = createStore<{ current: MutableWallpaper }>({
      current: { id: "broken", title: "Broken", version: "1", kind: "video" },
    })
    const mediaState: WallpaperMediaState = createRoot((dispose) => {
      edgeDispose = dispose
      return createWallpaperMedia(
        () => store.current,
        (choice) => {
          mediaReadCount++
          return Promise.resolve(choice.version === "1" ? invalidVideoURL : videoURL)
        },
        { loadTimeoutMs: 5000 },
      )
    })
    await waitFor(() => !mediaState.loading && mediaState.error.length > 0, "failed video error")
    assert(
      !find(".opencode-wallpaper-media", panel) && !panel.hasAttribute("data-wallpaper-media") && mediaState.url === "",
      "Failed video must unmount element and clear panel marker",
    )
    // Focus after failure must not resurrect the failed video element.
    window.dispatchEvent(new FocusEvent("blur"))
    window.dispatchEvent(new FocusEvent("focus"))
    await delay(30)
    assert(!find(".opencode-wallpaper-media", panel), "Focus after failure must not remount media")

    setStore(
      produce((draft) => {
        draft.current.version = "2"
      }),
    )
    await waitFor(() => mediaReadCount === 2 && !mediaState.loading && mediaState.url === videoURL, "in-place store version reload")
    assert(Boolean(findVideo(panel)), "Reloaded valid video must mount cleanly")
  } finally {
    edgeDispose?.()
    URL.revokeObjectURL(invalidVideoURL)
  }
}

async function runSelectedCase(): Promise<void> {
  const htmlSource = document.body.dataset["htmlSource"] ?? ""
  assert(htmlSource, "HTML sandbox source URL missing")
  const videoURL = URL.createObjectURL(new Blob([decodeBase64Bytes(DETERMINISTIC_WEBM_BASE64)], { type: "video/webm" }))
  const caseId = window.location.hash.replace(/^#case=/, "")

  const cases: Readonly<Record<string, { name: string; run: () => Promise<void> }>> = {
    "video-thumbnail": {
      name: "video thumbnail extraction",
      run: () => testVideoThumbnailExtraction(videoURL),
    },
    "static-and-headers": {
      name: "static switching and home/session header alignment",
      run: () => withHarness(videoURL, htmlSource, "file:first", testStaticSwitchingAndHeaderAlignment),
    },
    "video-and-routes": {
      name: "video playback and route switching",
      run: () => withHarness(videoURL, htmlSource, "file:video", testVideoPlaybackAndRoutes),
    },
    "html-sandbox": {
      name: "HTML sandbox and interruption recovery",
      run: () => withHarness(videoURL, htmlSource, "file:html", testHtmlSandboxAndRecovery),
    },
    "picker-dialog": {
      name: "picker dialog interactions",
      run: () => withHarness(videoURL, htmlSource, "file:first", testPickerDialog),
    },
    "settings-and-cleanup": {
      name: "settings page and disposal cleanup",
      run: () => withHarness(videoURL, htmlSource, "file:second", testSettingsPageAndCleanup),
    },
    "media-edge-cases": {
      name: "media failure teardown and store reactivity",
      run: () => testMediaLifecycleEdgeCases(videoURL, htmlSource),
    },
  }

  const selected = cases[caseId]
  assert(selected, `Unknown browser check case: ${caseId}`)

  try {
    await selected.run()
    document.body.dataset["result"] = JSON.stringify({ name: selected.name, pass: true })
  } catch (error) {
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error)
    document.body.dataset["result"] = JSON.stringify({ name: selected.name, pass: false, message })
  } finally {
    URL.revokeObjectURL(videoURL)
  }
}

void runSelectedCase().catch((error: unknown) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error)
  document.body.dataset["result"] = JSON.stringify({ name: "harness", pass: false, message })
})
