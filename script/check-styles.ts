import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { Schema } from "effect"
import { chromium } from "playwright-core"
import { build } from "vite"
import solid from "vite-plugin-solid"
import { createCatalog, type WallpaperCatalog } from "../src/main/catalog"
import { createWallpaperMediaServer, type WallpaperMediaServer } from "../src/main/media-server"

const root = fileURLToPath(new URL("..", import.meta.url))
const harnessEntry = path.join(root, "script/browser-check/harness.tsx")
const builtGuiVirtualId = "@wallpaper-built-gui"
const guiBundleCode = await Bun.file(path.join(root, "dist/gui-experimental.cjs")).text()

const BROWSER_CASES = [
  "video-thumbnail",
  "static-and-headers",
  "video-and-routes",
  "html-sandbox",
  "picker-dialog",
  "settings-and-cleanup",
  "media-edge-cases",
] as const

const CaseReport = Schema.Struct({
  name: Schema.String,
  pass: Schema.Boolean,
  message: Schema.optional(Schema.String),
})

const builtGuiModuleSource = [
  "export function loadBuiltGui(require) {",
  "  const module = { exports: {} }",
  "  const exports = module.exports",
  guiBundleCode,
  "  return module.exports",
  "}",
].join("\n")

const result = await build({
  configFile: false,
  logLevel: "error",
  plugins: [
    solid(),
    {
      name: "wallpaper-built-gui-virtual",
      resolveId(id) {
        return id === builtGuiVirtualId ? `\0${builtGuiVirtualId}` : undefined
      },
      load(id) {
        return id === `\0${builtGuiVirtualId}` ? builtGuiModuleSource : undefined
      },
    },
  ],
  build: {
    write: false,
    lib: { entry: harnessEntry, formats: ["iife"], name: "WallpaperStyleTest" },
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
})

const bundle = Array.isArray(result) ? result[0] : result
assert(bundle && "output" in bundle, "Browser test bundle failed to build")
const chunk = bundle.output.find((output) => output.type === "chunk")
assert(chunk?.type === "chunk", "Browser test bundle chunk missing")

const temporary = path.join(tmpdir(), "opencode")
await mkdir(temporary, { recursive: true })
const directory = await mkdtemp(path.join(temporary, "wallpaper-style-test-"))
let catalog: WallpaperCatalog | undefined
let media: WallpaperMediaServer | undefined

const sandboxHtml = `<!doctype html><html><body><script>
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
</script></body></html>`

async function runBrowserCase(
  browser: Awaited<ReturnType<typeof chromium.launchPersistentContext>>,
  htmlFile: string,
  caseId: string,
): Promise<string> {
  const page = await browser.newPage()
  try {
    await page.goto(`${pathToFileURL(htmlFile).href}#case=${caseId}`)
    await page.waitForFunction(() => document.body.hasAttribute("data-result"), undefined, { timeout: 20_000 })
    const rawReport = await page.evaluate(() => document.body.dataset["result"] ?? "")
    const report = Schema.decodeUnknownSync(CaseReport)(JSON.parse(rawReport))
    assert(report.pass, `[${report.name}] ${report.message ?? "Browser case failed"}`)
    return report.name
  } finally {
    await page.close()
  }
}

try {
  catalog = createCatalog(directory, () => undefined)
  const activeCatalog = catalog
  media = await createWallpaperMediaServer((request, signal) => activeCatalog.openMedia(request, signal))

  await Bun.write(path.join(directory, "sandbox.html"), sandboxHtml)
  await activeCatalog.refresh()
  const wallpaper = activeCatalog.state().images.find((image) => image.kind === "html")
  assert(wallpaper, "Sandbox fixture was not catalogued")
  const htmlSource = await media.source(wallpaper)
  const htmlFile = path.join(directory, "index.html")
  const pageStyles = [
    "body { --v2-background-bg-base: #222; --v2-text-text-base: #eee; --v2-border-border-base: #555;",
    "  --v2-border-border-strong: #eee; --v2-border-border-focus: #69f; margin: 0; }",
    '[data-action="wallpaper-preset"] { display: flex; width: 100%; }',
    '[data-slot="settings-row-copy"] { flex: 1; }',
    '[data-slot="settings-row-control"] { display: flex; justify-content: flex-end; }',
    '[data-slot="home-panel"] { position: relative; width: 672px; height: 400px; }',
    ".sticky.bg-v2-background-bg-base { position: sticky; top: 0; width: 672px; height: 48px; }",
    '[data-slot="session-chat-panel"] > .bg-v2-background-bg-base { position: relative; width: 672px; height: 300px; }',
    '[data-slot="session-location-bar"] { width: 672px; height: 36px; }',
    '[data-slot="collapsible-trigger"] { width: 672px; height: 32px; }',
  ].join("\n")

  const escapedHtmlSource = htmlSource.replaceAll("&", "&amp;")
  await Bun.write(
    htmlFile,
    `<!doctype html><html><head><style>${pageStyles}</style></head>
    <body data-html-source="${escapedHtmlSource}">
      <div data-slot="home-panel"><div class="sticky bg-v2-background-bg-base"></div></div>
      <div data-slot="session-chat-panel" hidden>
        <div class="bg-v2-background-bg-base">
          <div data-slot="session-location-bar"></div>
          <div data-component="edit-tool">
            <div data-component="collapsible">
              <div data-slot="collapsible-trigger" aria-expanded="true"></div>
            </div>
          </div>
        </div>
      </div>
      <script>${chunk.code.replaceAll("</script", "<\\/script")}</script>
    </body></html>`,
  )

  const defaultChrome =
    process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "chromium"
  const configured = process.env["CHROME_BIN"] ?? defaultChrome
  const chrome = path.isAbsolute(configured) ? configured : Bun.which(configured)
  assert(chrome, "Set CHROME_BIN to an installed Chrome or Chromium executable.")

  const browser = await chromium.launchPersistentContext(path.join(directory, "profile"), {
    executablePath: chrome,
    headless: true,
    chromiumSandbox: true,
  })
  try {
    const passedNames: string[] = []
    for (const caseId of BROWSER_CASES) {
      passedNames.push(await runBrowserCase(browser, htmlFile, caseId))
    }
    console.log(`Browser checks passed (${passedNames.length} isolated pages): ${passedNames.join(", ")}.`)
  } finally {
    await browser.close()
  }
} finally {
  media?.dispose()
  catalog?.dispose()
  await rm(directory, { recursive: true, force: true })
}
