import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL, fileURLToPath } from "node:url"
import { build } from "vite"
import solid from "vite-plugin-solid"
import { chromium } from "playwright-core"
import { createCatalog } from "../src/catalog"
import { createWallpaperMediaServer } from "../src/media-server"

const root = fileURLToPath(new URL("..", import.meta.url))
const entry = path.join(root, "script/virtual-style-test.tsx")
const guiCode = await Bun.file(path.join(root, "dist/gui-experimental.cjs")).text()
const source = `
import settingsCSS from ${JSON.stringify(path.join(root, "src/settings.css?inline"))}
import { createWallpaperStyles, wallpaperCanvasStyle, wallpaperVariableStyle } from ${JSON.stringify(path.join(root, "src/style.ts"))}
import { wallpaperTransitionStyle } from ${JSON.stringify(path.join(root, "src/transition.ts"))}
import { initial } from ${JSON.stringify(path.join(root, "src/preferences.ts"))}
import { WallpaperGalleryToggle } from ${JSON.stringify(path.join(root, "src/gallery-toggle.tsx"))}
import { WallpaperLiveIcon } from ${JSON.stringify(path.join(root, "src/live-icon.tsx"))}
import { WallpaperPreview } from ${JSON.stringify(path.join(root, "src/preview.tsx"))}
import { createWallpaperMedia, videoThumbnailBlob } from ${JSON.stringify(path.join(root, "src/media.ts"))}
import { createSignal, Show } from 'solid-js'
import { render } from 'solid-js/web'
import { createRoot, getOwner, runWithOwner } from 'solid-js'
import { createStore, produce } from 'solid-js/store'

const assert = (condition, message) => { if (!condition) throw new Error(message) }
const report = (result) => { document.body.dataset.result = btoa(JSON.stringify(result)) }
const waitFor = (condition, stage) => new Promise((resolve, reject) => {
  const start = performance.now()
  const check = () => {
    if (condition()) { resolve(); return }
    if (performance.now() - start > 2500) { reject(new Error('Media check timed out during ' + stage)); return }
    requestAnimationFrame(check)
  }
  check()
})
const waitForStyles = (condition, stage) => new Promise((resolve, reject) => {
  if (condition()) { resolve(); return }
  const observer = new MutationObserver(() => {
    if (!condition()) return
    observer.disconnect()
    clearTimeout(timer)
    resolve()
  })
  const timer = setTimeout(() => {
    observer.disconnect()
    reject(new Error('Built GUI setup did not update its styles during ' + stage))
  }, 2500)
  observer.observe(document.head, { childList: true, characterData: true, subtree: true })
})
async function check() {
  const row = document.querySelector('[data-action="wallpaper-preset"]')
  const section = document.querySelector('.opencode-wallpaper-gallery-section')
  const choice = document.querySelector('.opencode-wallpaper-picker-choice')
  const panel = document.querySelector('[data-slot="home-panel"]')
  const [expanded, setExpanded] = createSignal(false)
  const disposeToggle = render(() => <WallpaperGalleryToggle
    expanded={expanded()}
    controls="wallpaper-test-gallery"
    label={expanded() ? "Show less" : "Show more"}
    onToggle={() => setExpanded(value => !value)}
  />, document.querySelector('.opencode-wallpaper-gallery-toggle'))
  const toggle = document.querySelector('.opencode-wallpaper-gallery-toggle-button')
  assert(toggle.getAttribute('aria-expanded') === 'false', 'Gallery toggle must expose its collapsed state')
  assert(document.getElementById(toggle.getAttribute('aria-controls')), 'Gallery toggle must identify its controlled gallery')
  toggle.click()
  assert(toggle.getAttribute('aria-expanded') === 'true' && toggle.textContent === 'Show less', 'Expanded state and action label must update after clicking')
  const styles = createWallpaperStyles(settingsCSS, wallpaperCanvasStyle + wallpaperTransitionStyle)
  const caption = document.querySelector('.opencode-wallpaper-caption')
  const disposeIcon = render(() => <WallpaperLiveIcon label="Live wallpaper" />, caption.lastElementChild)
  assert(getComputedStyle(caption).display === 'flex', 'Gallery captions must keep live icons beside their titles')
  const titleBounds = caption.firstElementChild.getBoundingClientRect()
  const iconBounds = caption.querySelector('svg').getBoundingClientRect()
  assert(iconBounds.left >= titleBounds.right && iconBounds.top < titleBounds.bottom, 'Live icons must stay on the title row')
  assert(document.head.querySelectorAll('[data-wallpaper-style]').length === 3, 'Styles must attach to document.head')
  assert(getComputedStyle(choice).display === 'block', 'Picker choices must not run together inline')
  assert(getComputedStyle(row).flexDirection === 'column', 'Gallery row must stack the heading and controls')
  assert(getComputedStyle(section).display === 'grid', 'Gallery section CSS must apply')
  assert(section.getBoundingClientRect().width >= row.getBoundingClientRect().width - 1, 'Gallery must use the full settings row width')
  assert(getComputedStyle(document.querySelector('.opencode-wallpaper-gallery-toggle')).display === 'flex', 'Gallery toggle CSS must apply')
  const data = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aIOsAAAAASUVORK5CYII='), c => c.charCodeAt(0))
  const url = URL.createObjectURL(new Blob([data], { type: 'image/png' }))
  const image = new Image()
  image.src = url
  await image.decode()
  styles.update(wallpaperVariableStyle({ ...initial, enabled: true, tint: 40 }, url))
  assert(getComputedStyle(panel, '::before').backgroundImage.includes(url), 'Decoded wallpaper must reach the painted pseudo-element')
  assert(getComputedStyle(panel, '::before').content === '""', 'Wallpaper canvas rules must be active')
  styles.update('')
  assert(getComputedStyle(panel, '::before').content === 'none', 'Turning wallpaper off must disable the canvas')
  styles.dispose()
  disposeIcon()
  disposeToggle()
  URL.revokeObjectURL(url)
  assert(document.head.querySelectorAll('[data-wallpaper-style]').length === 0, 'All plugin styles must be removed on disposal')
  assert(getComputedStyle(choice).display !== 'block', 'Disposal must restore native picker styling')

  const shared = new Map([
    ['@opencode/plugin/gui', await import('@opencode/plugin/gui')],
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
  const canvas = document.createElement('canvas')
  canvas.width = 32
  canvas.height = 32
  const stream = canvas.captureStream(20)
  const recorder = new MediaRecorder(stream, { mimeType: 'video/webm' })
  const chunks = []
  const recording = new Promise(resolve => { recorder.ondataavailable = event => chunks.push(event.data); recorder.onstop = resolve })
  recorder.start()
  for (let frame = 0; frame < 6; frame++) {
    canvas.getContext('2d').fillStyle = frame % 2 ? '#ff0000' : '#0000ff'
    canvas.getContext('2d').fillRect(0, 0, 32, 32)
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  recorder.stop()
  await recording
  stream.getTracks().forEach(track => track.stop())
  const videoURL = URL.createObjectURL(new Blob(chunks, { type: 'video/webm' }))
  const thumbnail = await videoThumbnailBlob(videoURL, new AbortController().signal)
  assert(thumbnail.width === 32 && thumbnail.height === 32 && thumbnail.blob.size > 0, 'Video thumbnails must decode into still image frames')
  let cancelled = false
  try { await videoThumbnailBlob(videoURL, AbortSignal.abort()) } catch { cancelled = true }
  assert(cancelled, 'Cancelled video thumbnail requests must reject')
  const isolated = []
  const onMessage = event => { if (event.data?.wallpaperSandbox) isolated.push(event.data) }
  window.addEventListener('message', onMessage)
  let reads = 0
  const ctx = {
    signal: new AbortController().signal,
    desktop: {},
    stores: { preferences: { value: preferences, update: mutate => update(produce(mutate)) } },
    main: () => ({ state: () => ({ folder: '', ready: true, images: choices, error: '' }), read: async () => {
      reads++
      return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aIOsAAAAASUVORK5CYII='
    }, source: async choice => choice.id === 'file:html' ? document.body.dataset.htmlSource : videoURL }),
    t: key => key,
    toast: { show: () => ({ dismiss() {} }) },
    add: () => () => {},
  }
  const rules = () => document.head.querySelector('[data-wallpaper-style="image"]')?.textContent ?? ''
  try {
    runWithOwner(scope.owner, () => module.exports.default.setup(ctx))
    await waitForStyles(() => rules().includes('--wallpaper-image: url('), 'initial loading')
    assert(reads === 1, 'Built GUI setup must read its selected wallpaper')
    assert(getComputedStyle(choice).display === 'block', 'Built GUI setup must attach picker CSS')
    assert(getComputedStyle(panel, '::before').backgroundImage.startsWith('url("blob:'), 'Built GUI setup must paint its decoded image')
    const first = rules()
    update('preset', 'file:second')
    await waitForStyles(() => rules().includes('--wallpaper-image: url(') && rules() !== first, 'image replacement')
    assert(reads === 2, 'Built GUI setup must read a replacement wallpaper')
    update('enabled', false)
    await waitForStyles(() => rules() === '', 'disabling')
    assert(getComputedStyle(panel, '::before').content === 'none', 'Built GUI setup must withdraw the wallpaper when disabled')
    update('enabled', true)
    await waitForStyles(() => rules().includes('--wallpaper-image: url('), 're-enabling')
    update('preset', 'file:video')
    await waitFor(() => panel.querySelector('video')?.readyState >= 2, 'video playback')
    const video = panel.querySelector('video')
    assert(video.muted && video.loop && video.autoplay && video.playsInline, 'Live videos must be muted, looping, inline and autoplaying')
    assert(video.inert && video.tabIndex === -1 && video.getAttribute('aria-hidden') === 'true', 'Background media must not receive input or enter the accessibility tree')
    assert(getComputedStyle(video).pointerEvents === 'none', 'Background media must not intercept clicks')
    assert(getComputedStyle(video).zIndex === '-100' && getComputedStyle(panel, '::after').zIndex === '-99', 'Theme tint must stay above live media')
    assert(rules().includes('--wallpaper-image: none'), 'Video playback must replace the static image layer')
    await waitFor(() => video.currentTime > 0, 'muted autoplay')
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
    update('preset', 'file:html')
    await waitFor(() => isolated.length > 0, 'HTML sandbox execution')
    const iframe = panel.querySelector('iframe')
    assert(iframe && iframe.getAttribute('sandbox') === 'allow-scripts', 'HTML wallpapers must allow scripts without same-origin, popups or top navigation')
    assert(iframe.inert && iframe.tabIndex === -1 && iframe.referrerPolicy === 'no-referrer', 'HTML backgrounds must remain non-interactive and omit referrers')
    assert(isolated[0].parentBlocked && isolated[0].storageBlocked && isolated[0].fetchBlocked, 'HTML must not read the host, use local storage or fetch external assets')
    assert(!video.isConnected && !video.hasAttribute('src'), 'Replacing live media must stop and release the previous video')
    const previewHost = document.createElement('span')
    previewHost.className = 'opencode-wallpaper-thumbnail'
    document.body.append(previewHost)
    const [previewing, setPreviewing] = createSignal(false)
    const disposePreview = render(() => <Show when={previewing()}><WallpaperPreview choice={choices[2]} read={ctx.main().source} /></Show>, previewHost)
    assert(!previewHost.querySelector('iframe'), 'Live previews must not load until hovered or focused')
    setPreviewing(true)
    await waitFor(() => isolated.length > 1, 'live preview')
    assert(preferences.preset === 'file:html' && panel.querySelector('iframe') === iframe, 'Previewing must not change the active wallpaper')
    const preview = previewHost.querySelector('iframe')
    setPreviewing(false)
    assert(!preview.isConnected && !preview.hasAttribute('src'), 'Leaving a tile must dispose its live preview')
    disposePreview()
    previewHost.remove()
    update('enabled', false)
    await waitFor(() => !panel.querySelector('.opencode-wallpaper-media') && rules() === '', 'live disabling')
    assert(!iframe.hasAttribute('src') && !panel.hasAttribute('data-wallpaper-media'), 'Turning wallpaper off must release HTML and remove its marker')
    update('enabled', true)
    await waitFor(() => isolated.length > 2, 'live re-enabling')
    update('preset', 'file:first')
    await waitForStyles(() => rules().includes('--wallpaper-image: url('), 'live to static switching')
    assert(!panel.querySelector('.opencode-wallpaper-media'), 'Switching to a still image must dispose live playback')
  } finally {
    scope.dispose()
    window.removeEventListener('message', onMessage)
    URL.revokeObjectURL(videoURL)
  }
  assert(!document.querySelector('.opencode-wallpaper-media'), 'Built GUI setup must release every media element on cleanup')
  assert(document.head.querySelectorAll('[data-wallpaper-style]').length === 0, 'Built GUI setup must remove all owned styles on cleanup')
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
  await new Promise(resolve => setTimeout(resolve, 50))
  assert(panel.querySelector('iframe') === currentMedia && !panel.querySelector('video'), 'Stale reads and poster changes must not replace current playback')
  selectMedia({ id: 'cancelled', title: 'Cancelled', version: '1', kind: 'video' })
  disposeMedia()
  cancelledRead.resolve(videoURL)
  await new Promise(resolve => setTimeout(resolve, 50))
  assert(!document.querySelector('.opencode-wallpaper-media'), 'Disposing while a read is pending must prevent late media mounts')
  report({ pass: true, galleryWidth: section.getBoundingClientRect().width, imageDecoded: image.naturalWidth > 0 })
}
check().catch(error => report({ pass: false, message: error.message }))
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
    body { --v2-background-bg-base: #222; --v2-text-text-base: #eee; }
    [data-action="wallpaper-preset"] { display: flex; width: 672px; }
    [data-slot="settings-row-copy"] { flex: 1; }
    [data-slot="settings-row-control"] { display: flex; justify-content: flex-end; }
    [data-slot="home-panel"] { width: 672px; height: 400px; }
  </style></head><body data-html-source="${htmlSource.replaceAll("&", "&amp;")}">
    <div class="opencode-wallpaper-settings"><div data-action="wallpaper-preset">
      <div data-slot="settings-row-copy">Choose a wallpaper</div>
      <div data-slot="settings-row-control"><div class="opencode-wallpaper-gallery-section">
        <div id="wallpaper-test-gallery" class="opencode-wallpaper-gallery"><button><span class="opencode-wallpaper-caption"><span>Koi Pond</span><span></span></span></button><button>Mountains</button><button>+</button></div>
        <div class="opencode-wallpaper-gallery-toggle"></div>
      </div></div>
    </div></div>
    <div class="opencode-wallpaper-picker"><div class="opencode-wallpaper-picker-list">
      <button class="opencode-wallpaper-picker-choice">Aurora</button><button class="opencode-wallpaper-picker-choice">Mountains</button>
    </div></div><div data-slot="home-panel"></div>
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
    const encoded = await page.locator("body").getAttribute("data-result")
    assert(encoded, "Chrome did not report the stylesheet test result")
    const report = JSON.parse(Buffer.from(encoded, "base64").toString()) as { pass: boolean; message?: string }
    assert(report.pass, report.message ?? "Rendered stylesheet check failed")
  } finally {
    await browser.close()
  }
  console.log("Browser checks passed: built GUI setup, static/live switching, muted video playback, thumbnails, HTML isolation, previews, route changes, on/off, gallery accessibility, and cleanup.")
} finally {
  media.dispose()
  catalog.dispose()
  await rm(directory, { recursive: true, force: true })
}
