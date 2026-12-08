import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL, fileURLToPath } from "node:url"
import { build } from "vite"
import solid from "vite-plugin-solid"
import { chromium } from "playwright-core"
import { createCatalog } from "../src/main/catalog"
import { createWallpaperMediaServer } from "../src/main/media-server"

const root = fileURLToPath(new URL("..", import.meta.url))
const entry = path.join(root, "script/virtual-style-test.tsx")
const guiCode = await Bun.file(path.join(root, "dist/gui-experimental.cjs")).text()
const source = `
import { initial } from ${JSON.stringify(path.join(root, "src/shared/preferences.ts"))}
import { WallpaperPreview } from ${JSON.stringify(path.join(root, "src/renderer/ui/preview.tsx"))}
import { createWallpaperMedia, videoThumbnailBlob } from ${JSON.stringify(path.join(root, "src/renderer/media.ts"))}
import { createSignal, Show, createRoot, getOwner, runWithOwner } from 'solid-js'
import { render } from 'solid-js/web'
import { createStore, produce } from 'solid-js/store'

const assert = (condition, message) => { if (!condition) throw new Error(message) }
const report = result => { document.body.dataset.result = JSON.stringify(result) }
const find = (selector, root = document) => root.querySelector(selector)
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const setValue = (element, value, type = 'change') => {
  element.value = String(value)
  element.dispatchEvent(new Event(type, { bubbles: true }))
}
const press = (element, key, extra = {}) => element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }))
const waitFor = async (condition, stage) => {
  const deadline = performance.now() + 2500
  while (!condition()) {
    if (performance.now() > deadline) throw new Error('Browser check timed out during ' + stage)
    await new Promise(resolve => requestAnimationFrame(resolve))
  }
}
function mount(view, className = '') {
  const host = document.createElement('div')
  host.className = className
  document.body.append(host)
  const dispose = render(view, host)
  return { host, dispose: () => { dispose(); host.remove() } }
}
async function check() {
  const panel = find('[data-slot="home-panel"]')
  const data = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aIOsAAAAASUVORK5CYII='), c => c.charCodeAt(0))

  const sdk = await import('@opencode/plugin/gui')
  const shared = new Map([
    ['@opencode/plugin/gui', { ...sdk, usePlugin: () => ctx }],
    ['effect', await import('effect')],
    ['solid-js', await import('solid-js')],
    ['solid-js/web', await import('solid-js/web')],
    ['solid-js/store', await import('solid-js/store')],
  ])
  const module = { exports: {} }
  new Function('module', 'exports', 'require', ${JSON.stringify(guiCode)})(module, module.exports, name => {
    if (shared.has(name)) return shared.get(name)
    if (name.startsWith('node:')) return {}
    throw new Error('Unexpected GUI runtime module: ' + name)
  })
  const [preferences, update] = createStore({ ...initial, enabled: true, preset: 'file:first' })
  const scope = createRoot(dispose => ({ dispose, owner: getOwner() }))
  const choices = ['first', 'second'].map(title => ({ id: 'file:' + title, title, version: '1' }))
  choices.push({ id: 'file:html', title: 'Pond', version: '1', kind: 'html' })
  choices.push({ id: 'file:video', title: 'Video', version: '1', kind: 'video' })
  // Six 32px VP8 frames, red then blue. Avoid live capture timing in headless Chrome.
  const videoData = Uint8Array.from(atob('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAALHEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHGTbuMU6uEElTDZ1OsggEiTbuMU6uEHFO7a1OsggKx7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBNgIRMYXZmV0GETGF2ZkSJiECCwAAAAAAAFlSua9euAQAAAAAAAE7XgQFzxYgAAAAAAAAAAZyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhAX14QDgkLCBILqBIJqBAlWwhFW5gQFV7oEA7AEAAAAAAAACAAASVMNn0HNzzWPAi2PFiAAAAAAAAAABZ8iYRaOHRU5DT0RFUkSHi0xhdmMgbGlidnB4Z8ihRaOIRFVSQVRJT05Eh5MwMDowMDowMC42MDAwMDAwMDAAH0O2dUE054EAo76BAACAEAMAnQEqIAAgAABHCIWFiJmEiAICAnWqA/gD+gIIWS6QcP79bvP/5G/j50b/yOP//Eqe44nj//xGgKOtgQBkANEBAAEQEAAYAB5X9AwAQQ4A/v1u8//kb+PnRv/I4//8Sp7jieP//EaAo62BAMgA0QEAARAQABgAHlf0DABBDgD+/W7z/+Rv4+dG/8jj//xKnuOJ4//8RoCjr4EBLADRAQABEBAAGAAeV/QMAEEOAP7/TRL//Eqe44nj//xKp/9GCV/GCV/GH94Qo6+BAZAA0QEAARAQABgAHlf0DABBDgD+/00S//xKnuOJ4//8Sqf/Rglfxglfxh/eEKOvgQH0ANEBAAEQEAAYAB5X9AwAQQ4A/v9NEv/8Sp7jieP//Eqn/0YJX8YJX8Yf3hAcU7trkbuPs4EAt4r3gQHxggF38IED'), c => c.charCodeAt(0))
  const videoURL = URL.createObjectURL(new Blob([videoData], { type: 'video/webm' }))
  const thumbnail = await videoThumbnailBlob(videoURL, new AbortController().signal)
  assert(thumbnail.width === 32 && thumbnail.height === 32 && thumbnail.blob.size > 0, 'Video thumbnails must decode into still image frames')
  let cancelled = false
  try { await videoThumbnailBlob(videoURL, AbortSignal.abort()) } catch { cancelled = true }
  assert(cancelled, 'Cancelled video thumbnail requests must reject')
  const isolated = [], frames = []
  const onMessage = event => {
    if (event.data?.wallpaperSandbox) isolated.push(event.data)
    if (event.data?.wallpaperFrame) frames.push(event.data)
  }
  window.addEventListener('message', onMessage)
  let reads = 0, refreshed = 0, openedSettings = '', dialogView, settingsPage, settingsView
  const commands = []
  const Reader = window.FileReader
  const ctx = {
    signal: new AbortController().signal,
    desktop: {},
    stores: { preferences: { value: preferences, update: mutate => update(produce(mutate)) } },
    main: () => ({ refresh: async () => { refreshed++; return true }, state: () => ({ folder: '', ready: true, images: choices, error: '' }), read: async () => {
      reads++
      return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aIOsAAAAASUVORK5CYII='
    }, source: async choice => choice.id === 'file:html' ? document.body.dataset.htmlSource : videoURL }),
    t: key => key,
    toast: { show: () => ({ dismiss() {} }) },
    add: (type, item) => { if (type === sdk.Command) commands.push(item()); else if (type === sdk.SettingsPage) settingsPage = item; return () => {} },
    layout: { settings: id => { openedSettings = id } },
    ui: {
      Button: props => <button disabled={props.disabled} onClick={props.onClick}>{props.children}</button>,
      Dialog: props => <div role="dialog" aria-label={props.title}>{props.children}{props.footer}</div>,
      SettingsLayout: props => props.children,
      SettingsSection: props => props.children,
      SettingsRow: props => <div data-component="settings-row" data-action={props.id}><div data-slot="settings-row-copy">{props.title}{props.description}</div><div data-slot="settings-row-control">{props.children}</div></div>,
      Switch: props => <input type="checkbox" aria-label={props.label} checked={props.checked} disabled={props.disabled} onChange={event => props.onChange(event.currentTarget.checked)} />,
      Select: props => <select aria-label={props.label} value={props.value} onChange={event => props.onChange(event.currentTarget.value)}>{props.options.map(option => <option value={option.value}>{option.label}</option>)}</select>,
    },
    dialogs: { open: factory => {
      dialogView = mount(() => factory({ close: () => dialogView.dispose() }))
    } },
  }
  const rules = () => document.head.querySelector('[data-wallpaper-style="image"]')?.textContent ?? ''
  const change = (field, value, condition, stage) => {
    update(field, value)
    return waitFor(condition, stage)
  }
  try {
    runWithOwner(scope.owner, () => module.exports.default.setup(ctx))
    await waitFor(() => rules().includes('--wallpaper-image: url('), 'initial loading')
    assert(reads === 1, 'Built GUI setup must read its selected wallpaper')
    assert(getComputedStyle(panel, '::before').backgroundImage.startsWith('url("blob:'), 'Built GUI setup must paint its decoded image')
    assert(document.head.querySelectorAll('[data-wallpaper-style]').length === 3, 'Styles must attach to document.head')
    assert(getComputedStyle(panel, '::before').content === '""', 'Wallpaper canvas rules must be active')
    const first = rules()
    await change('preset', 'file:second', () => rules().includes('--wallpaper-image: url(') && rules() !== first, 'image replacement')
    assert(reads === 2, 'Built GUI setup must read a replacement wallpaper')
    await change('enabled', false, () => rules() === '', 'disabling')
    assert(getComputedStyle(panel, '::before').content === 'none', 'Built GUI setup must withdraw the wallpaper when disabled')
    await change('enabled', true, () => rules().includes('--wallpaper-image: url('), 're-enabling')
    await change('preset', 'file:video', () => find('video', panel)?.readyState >= 2, 'video playback')
    const video = panel.querySelector('video')
    assert(video.muted && video.loop && video.autoplay && video.playsInline, 'Live videos must be muted, looping, inline and autoplaying')
    assert(video.inert && video.tabIndex === -1 && video.getAttribute('aria-hidden') === 'true', 'Background media must not receive input or enter the accessibility tree')
    assert(getComputedStyle(video).pointerEvents === 'none', 'Background media must not intercept clicks')
    assert(getComputedStyle(video).zIndex === '-100' && getComputedStyle(panel, '::after').zIndex === '-99', 'Theme tint must stay above live media')
    assert(rules().includes('--wallpaper-image: none'), 'Video playback must replace the static image layer')
    await waitFor(() => video.currentTime > 0, 'muted autoplay')
    window.dispatchEvent(new FocusEvent('blur'))
    video.pause()
    window.dispatchEvent(new FocusEvent('focus'))
    await waitFor(() => !video.paused, 'video focus recovery')
    const session = document.createElement('div')
    session.dataset.component = 'new-session'
    session.style.cssText = 'width:400px;height:200px'
    document.body.append(session)
    panel.hidden = true
    await waitFor(() => video.parentElement === session, 'route replacement')
    assert(!panel.hasAttribute('data-wallpaper-media') && session.hasAttribute('data-wallpaper-media'), 'Media markers must follow the visible panel')
    session.hidden = true
    await waitFor(() => !video.isConnected && video.paused, 'hidden panel playback suspension')
    panel.hidden = false
    await waitFor(() => video.parentElement === panel, 'route restoration')
    session.remove()
    await change('preset', 'file:html', () => isolated.length > 0, 'HTML sandbox execution')
    const iframe = panel.querySelector('iframe')
    assert(iframe && iframe.getAttribute('sandbox') === 'allow-scripts', 'HTML wallpapers must allow scripts without same-origin, popups or top navigation')
    assert(iframe.inert && iframe.tabIndex === -1 && iframe.referrerPolicy === 'no-referrer', 'HTML backgrounds must remain non-interactive and omit referrers')
    assert(isolated[0].parentBlocked && isolated[0].storageBlocked && isolated[0].fetchBlocked, 'HTML must not read the host, use local storage or fetch external assets')
    assert(!video.isConnected && !video.hasAttribute('src'), 'Replacing live media must stop and release the previous video')
    await waitFor(() => frames.length > 0, 'HTML animation')
    const srcChanges = new MutationObserver(() => {})
    srcChanges.observe(iframe, { attributes: true, attributeFilter: ['src'] })
    for (const mode of ['focus', 'visibility', 'both']) {
      iframe.contentWindow.postMessage('stop-wallpaper', '*')
      await waitFor(() => frames.at(-1)?.stopped, 'interrupted HTML animation')
      const loads = isolated.length, ticks = frames.length
      if (mode !== 'visibility') window.dispatchEvent(new FocusEvent('blur'))
      if (mode !== 'focus') {
        Object.defineProperty(document, 'hidden', { configurable: true, value: true })
        document.dispatchEvent(new Event('visibilitychange'))
        if (mode === 'both') {
          srcChanges.takeRecords()
          window.dispatchEvent(new FocusEvent('focus'))
          assert(!srcChanges.takeRecords().length, 'Hidden HTML must not restart before the app returns')
        }
        Object.defineProperty(document, 'hidden', { configurable: true, value: false })
        document.dispatchEvent(new Event('visibilitychange'))
        delete document.hidden
      } else window.dispatchEvent(new FocusEvent('focus'))
      await waitFor(() => isolated.length === loads + 1 && frames.length > ticks && !frames.at(-1).stopped, 'HTML interruption recovery')
      assert(panel.querySelector('iframe') === iframe && preferences.preset === 'file:html', 'Recovering HTML must keep its frame, sandbox and wallpaper selection')
      window.dispatchEvent(new FocusEvent('focus'))
      await delay(50)
      assert(isolated.length === loads + 1, 'Repeated focus without an interruption must not reload HTML')
    }
    srcChanges.disconnect()
    const [previewing, setPreviewing] = createSignal(false)
    const previewView = mount(() => <Show when={previewing()}><WallpaperPreview choice={choices[2]} read={ctx.main().source} /></Show>, 'opencode-wallpaper-thumbnail')
    const previewHost = previewView.host
    assert(!previewHost.querySelector('iframe'), 'Live previews must not load until hovered or focused')
    const previewLoads = isolated.length
    setPreviewing(true)
    await waitFor(() => isolated.length > previewLoads, 'live preview')
    assert(preferences.preset === 'file:html' && panel.querySelector('iframe') === iframe, 'Previewing must not change the active wallpaper')
    const preview = previewHost.querySelector('iframe')
    setPreviewing(false)
    assert(!preview.isConnected && !preview.hasAttribute('src'), 'Leaving a tile must dispose its live preview')
    previewView.dispose()
    await change('enabled', false, () => !find('.opencode-wallpaper-media', panel) && rules() === '', 'live disabling')
    assert(!iframe.hasAttribute('src') && !panel.hasAttribute('data-wallpaper-media'), 'Turning wallpaper off must release HTML and remove its marker')
    const enabledLoads = isolated.length
    await change('enabled', true, () => isolated.length > enabledLoads, 'live re-enabling')
    await change('preset', 'file:first', () => rules().includes('--wallpaper-image: url('), 'live to static switching')
    assert(!panel.querySelector('.opencode-wallpaper-media'), 'Switching to a still image must dispose live playback')
    const command = commands.find(command => command.id === 'choose')
    assert(command.slash.name === 'wallpaper', 'The wallpaper picker must be available as a slash command')
    await command.run()
    assert(refreshed === 1, 'Opening the picker must refresh the wallpaper catalog')
    const dialog = () => find('[role="dialog"]')
    const search = dialog().querySelector('[role="combobox"]')
    assert(getComputedStyle(find('.opencode-wallpaper-picker-choice', dialog())).display === 'block', 'Built GUI setup must attach picker CSS')
    const active = () => document.getElementById(search.getAttribute('aria-activedescendant'))
    assert(document.activeElement === search && active().getAttribute('aria-label') === 'first', 'Picker must focus search and expose the current option')
    assert(document.getElementById(search.getAttribute('aria-controls')).getAttribute('role') === 'listbox', 'Picker combobox must control its listbox')
    press(search, 'ArrowUp')
    assert(active().getAttribute('aria-label') === 'Video', 'Arrow navigation must wrap from first to last')
    press(search, 'ArrowDown', { ctrlKey: true }); press(search, 'ArrowDown', { isComposing: true })
    assert(active().getAttribute('aria-label') === 'Video', 'Modified and composing keys must not navigate')
    press(search, 'ArrowDown')
    assert(active().getAttribute('aria-label') === 'first', 'Arrow navigation must wrap from last to first')
    setValue(search, ' PD ', 'input')
    assert(active().getAttribute('aria-label') === 'Pond' && active().getAttribute('aria-description') === 'image.live', 'Picker search must match case-insensitive subsequences and label live choices')
    setValue(search, 'not present', 'input'); press(search, 'Enter')
    assert(dialog().querySelector('[role="status"]') && !search.hasAttribute('aria-activedescendant') && preferences.preset === 'file:first', 'Empty search must announce no results without selecting')
    setValue(search, '', 'input')
    const last = dialog().querySelector('[role="option"]:last-child')
    last.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
    assert(active() === last, 'Pointer movement must update the active picker option')
    last.focus(); press(last, 'ArrowUp')
    assert(document.activeElement === active() && active().getAttribute('aria-label') === 'Pond', 'Arrow navigation from the list must move focus with its active option')
    search.focus()
    setValue(search, 'sec', 'input'); press(search, 'Enter')
    assert(!dialog() && preferences.enabled && preferences.preset === 'file:second', 'Enter must select its matching wallpaper and close the picker')
    await command.run()
    const footer = find('.opencode-wallpaper-picker-footer', dialog())
    const [toggleWallpaper, openSettings] = footer.querySelectorAll('button')
    toggleWallpaper.click()
    assert(dialog() && !preferences.enabled && preferences.preset === 'file:second', 'Turning wallpaper off must keep the picker open and remember the selection')
    toggleWallpaper.click()
    assert(preferences.enabled, 'Picker toggle must re-enable wallpaper')
    openSettings.click()
    assert(!dialog() && openedSettings === 'wallpaper', 'Settings action must close the picker and open wallpaper settings')
    settingsView = mount(settingsPage.render)
    const settingsHost = settingsView.host
    settingsHost.style.width = '320px'
    await waitFor(() => find('.opencode-wallpaper-gallery-toggle-button', settingsHost), 'collapsed settings gallery')
    const gallery = find('.opencode-wallpaper-gallery', settingsHost)
    const toggle = find('.opencode-wallpaper-gallery-toggle-button', settingsHost)
    assert(toggle.getAttribute('aria-expanded') === 'false' && toggle.textContent === 'gallery.showMore', 'Gallery toggle must expose its collapsed state')
    assert(document.getElementById(toggle.getAttribute('aria-controls')) === gallery, 'Gallery toggle must identify its controlled gallery')
    assert(getComputedStyle(toggle.parentElement).display === 'flex', 'Gallery toggle CSS must apply')
    assert(gallery.children.length === 2 && find('.opencode-wallpaper-add', gallery), 'Collapsed one-column gallery must show one wallpaper and the add tile')
    toggle.click()
    assert(toggle.getAttribute('aria-expanded') === 'true' && toggle.textContent === 'gallery.showLess', 'Expanded state and action label must update after clicking')
    assert(gallery.children.length === 5, 'Expanded gallery must show all four wallpapers and the add tile')
    toggle.click()
    assert(gallery.children.length === 2 && toggle.getAttribute('aria-expanded') === 'false' && toggle.textContent === 'gallery.showMore', 'Show less must restore the collapsed gallery and label')
    toggle.click()
    const control = name => find(':is(input, select)[aria-label="' + name + '.title"]', settingsHost)
    const selectedTile = find('[aria-pressed="true"]', settingsHost)
    for (const [name, value] of [['tint', 0], ['brightness', 150]]) {
      const range = control(name)
      const output = find('output', range.parentElement)
      setValue(range, value, 'input')
      assert(preferences[name] === value && output.textContent === value + '%', 'Native range input must update preferences and its percentage output: ' + name)
      update(name, initial[name])
      assert(range.value === String(initial[name]) && output.textContent === initial[name] + '%', 'External preference changes must update range controls: ' + name)
    }
    assert(!control('duration') && !control('transition'), 'Slideshow options must be hidden while disabled')
    const slideshow = control('slideshow')
    slideshow.click()
    for (const [name, values] of [['fit', ['cover', 'contain']], ['transition', ['none', 'fade']]]) {
      const select = control(name)
      assert(JSON.stringify([...select.options].map(option => option.value)) === JSON.stringify(values), 'Settings selects must retain their enum choices: ' + name)
      setValue(select, values.find(value => value !== select.value))
      assert(preferences[name] === select.value, 'Settings select changes must persist: ' + name)
    }
    const duration = control('duration')
    for (const [value, expected] of [[5, 5], [86400, 86400], [4, 86400], [86401, 86400], [5.5, 86400], ['', 86400]]) {
      setValue(duration, value)
      assert(preferences.duration === expected && duration.value === String(expected), 'Duration must accept integer limits and restore invalid edits: ' + value)
    }
    slideshow.click()
    assert(!control('duration') && !control('transition'), 'Stopping slideshow must remove its dependent controls')
    let pendingReader, aborted = 0
    window.FileReader = class extends Reader {
      readAsDataURL() { pendingReader = this }
      abort() { aborted++; this.onabort?.(new ProgressEvent('abort')) }
    }
    const fileInput = settingsHost.querySelector('input[type="file"]')
    const files = new DataTransfer()
    files.items.add(new File([data], 'new.png', { type: 'image/png' }))
    fileInput.files = files.files
    fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    await waitFor(() => pendingReader, 'pending upload')
    assert(fileInput.disabled && settingsHost.querySelector('.opencode-wallpaper-add').getAttribute('aria-busy') === 'true', 'Pending uploads must expose busy and disabled controls')
    selectedTile.click()
    await Promise.resolve()
    assert(aborted === 1 && !fileInput.disabled && preferences.images.length === 0 && preferences.preset === 'file:second', 'Selecting a tile must abort a pending upload without saving it or changing the selection')
    await command.run()
    const choice = find('.opencode-wallpaper-picker-choice', dialog())
    const row = find('[data-action="wallpaper-preset"]', settingsHost)
    const section = find('.opencode-wallpaper-gallery-section', settingsHost)
    const caption = find('.opencode-wallpaper-live-icon', gallery).parentElement
    selectedTile.focus()
    assert(selectedTile.matches(':focus-visible') && getComputedStyle(selectedTile).outlineWidth === '2px' && getComputedStyle(selectedTile).outlineOffset === '2px', 'Focused selected gallery tiles must retain the 2px keyboard outline')
    assert(getComputedStyle(caption).display === 'flex', 'Gallery captions must keep live icons beside their titles')
    const titleBounds = caption.firstElementChild.getBoundingClientRect()
    const iconBounds = find('svg', caption).getBoundingClientRect()
    assert(iconBounds.left >= titleBounds.right && iconBounds.top < titleBounds.bottom, 'Live icons must stay on the title row')
    assert(getComputedStyle(choice).display === 'block', 'Picker choices must not run together inline')
    assert(getComputedStyle(row).flexDirection === 'column', 'Gallery row must stack the heading and controls')
    assert(getComputedStyle(section).display === 'grid', 'Gallery section CSS must apply')
    assert(section.getBoundingClientRect().width >= row.getBoundingClientRect().width - 1, 'Gallery must use the full settings row width')
    scope.dispose()
    window.dispatchEvent(new FocusEvent('blur'))
    window.dispatchEvent(new FocusEvent('focus'))
    await delay(50)
    assert(!find('.opencode-wallpaper-media'), 'Built GUI setup must release every media element on cleanup')
    assert(document.head.querySelectorAll('[data-wallpaper-style]').length === 0, 'Built GUI setup must remove all owned styles on cleanup')
    assert(getComputedStyle(choice).display !== 'block', 'Disposal must restore native picker styling')
  } finally {
    delete document.hidden
    window.FileReader = Reader
    settingsView?.dispose()
    dialogView?.dispose()
    scope.dispose()
    window.removeEventListener('message', onMessage)
    URL.revokeObjectURL(videoURL)
  }
  const pending = Promise.withResolvers()
  const cancelledRead = Promise.withResolvers()
  let selectMedia, disposeMedia
  createRoot(dispose => {
    disposeMedia = dispose
    const [selection, select] = createSignal()
    selectMedia = select
    createWallpaperMedia(selection, choice => choice.id === 'stale' ? pending.promise : choice.id === 'cancelled' ? cancelledRead.promise : Promise.resolve(document.body.dataset.htmlSource))
  })
  selectMedia({ id: 'stale', title: 'Stale', version: '1', kind: 'video' })
  selectMedia({ id: 'current', title: 'Current', version: '1', kind: 'html' })
  await waitFor(() => panel.querySelector('iframe'), 'rapid media selection')
  const currentMedia = panel.querySelector('iframe')
  selectMedia({ id: 'current', title: 'Current', version: '1', kind: 'html', poster: { id: 'poster', version: '2' } })
  pending.resolve(videoURL)
  await delay(50)
  assert(panel.querySelector('iframe') === currentMedia && !panel.querySelector('video'), 'Stale reads and poster changes must not replace current playback')
  selectMedia({ id: 'cancelled', title: 'Cancelled', version: '1', kind: 'video' })
  disposeMedia()
  cancelledRead.resolve(videoURL)
  await delay(50)
  assert(!document.querySelector('.opencode-wallpaper-media'), 'Disposing while a read is pending must prevent late media mounts')
  report({ pass: true })
}
check().catch(error => report({ pass: false, message: [error.stack ?? error.message, error.cause?.stack ?? error.cause?.message].filter(Boolean).join('\\n') }))
`

const result = await build({
  configFile: false,
  logLevel: "error",
  plugins: [solid(), { name: "wallpaper-style-test", resolveId: (id) => id === entry ? entry : undefined, load: (id) => id === entry ? source : undefined }],
  build: { write: false, lib: { entry, formats: ["iife"], name: "WallpaperStyleTest" }, rollupOptions: { output: { inlineDynamicImports: true } } },
})
const bundle = Array.isArray(result) ? result[0] : result
assert(bundle && "output" in bundle)
const chunk = bundle.output.find((output) => output.type === "chunk")
assert(chunk?.type === "chunk")
const temporary = path.join(tmpdir(), "opencode")
await mkdir(temporary, { recursive: true })
const directory = await mkdtemp(path.join(temporary, "wallpaper-style-test-"))
const catalog = createCatalog(directory, () => {})
const media = await createWallpaperMediaServer(catalog.openMedia)
try {
  await Bun.write(path.join(directory, "sandbox.html"), `<!doctype html><html><body><script>
    let stopped = false
    const animate = () => {
      if (stopped) return
      parent.postMessage({ wallpaperFrame: true }, '*')
      requestAnimationFrame(animate)
    }
    requestAnimationFrame(animate)
    addEventListener('message', event => {
      if (event.data !== 'stop-wallpaper') return
      stopped = true
      parent.postMessage({ wallpaperFrame: true, stopped: true }, '*')
    })
    void (async () => {
      const result = { wallpaperSandbox: true, parentBlocked: false, storageBlocked: false, fetchBlocked: false }
      try { parent.document.body } catch { result.parentBlocked = true }
      try { localStorage.getItem('preferences') } catch { result.storageBlocked = true }
      try { await fetch('/blocked') } catch { result.fetchBlocked = true }
      parent.postMessage(result, '*')
    })()
  </script></body></html>`)
  await catalog.refresh()
  const wallpaper = catalog.state().images.find((image) => image.kind === "html")
  assert(wallpaper, "Sandbox fixture was not catalogued")
  const htmlSource = await media.source(wallpaper)
  const html = path.join(directory, "index.html")
  await Bun.write(html, `<!doctype html><html><head><style>
    body { --v2-background-bg-base: #222; --v2-text-text-base: #eee; --v2-border-border-base: #555; --v2-border-border-strong: #eee; --v2-border-border-focus: #69f; }
    [data-action="wallpaper-preset"] { display: flex; width: 100%; }
    [data-slot="settings-row-copy"] { flex: 1; }
    [data-slot="settings-row-control"] { display: flex; justify-content: flex-end; }
    [data-slot="home-panel"] { width: 672px; height: 400px; }
  </style></head><body data-html-source="${htmlSource.replaceAll("&", "&amp;")}">
    <div data-slot="home-panel"></div>
    <script>${chunk.code.replaceAll("</script", "<\\/script")}</script>
  </body></html>`)
  const configured = process.env.CHROME_BIN ?? (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "chromium")
  const chrome = path.isAbsolute(configured) ? configured : Bun.which(configured)
  assert(chrome, "Set CHROME_BIN to an installed Chrome or Chromium executable.")
  const browser = await chromium.launchPersistentContext(path.join(directory, "profile"), {
    executablePath: chrome,
    headless: true,
    chromiumSandbox: true,
  })
  try {
    const page = await browser.newPage()
    await page.goto(pathToFileURL(html).href)
    await page.waitForFunction(() => document.body.hasAttribute("data-result"), undefined, { timeout: 20000 })
    const report = await page.evaluate(() => JSON.parse(document.body.dataset.result ?? "null")) as { pass: boolean; message?: string }
    assert(report, "Chrome did not report the stylesheet test result")
    assert(report.pass, report.message ?? "Rendered stylesheet check failed")
  } finally {
    await browser.close()
  }
  console.log("Browser checks passed: built GUI setup, static/live switching, video, thumbnails, HTML isolation, previews, routes, picker, settings focus/ranges/slideshow/upload cancellation, and cleanup.")
} finally {
  media.dispose()
  catalog.dispose()
  await rm(directory, { recursive: true, force: true })
}
