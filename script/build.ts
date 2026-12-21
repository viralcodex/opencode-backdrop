import assert from "node:assert/strict"
import { copyFile, mkdir, readdir, rm } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import en from "../src/shared/i18n/en"

const root = fileURLToPath(new URL("..", import.meta.url))
const srcDir = path.join(root, "src")
const outDir = path.join(root, "dist")

async function bundleHelper(): Promise<string> {
  const result = await Bun.build({
    entrypoints: [path.join(srcDir, "main", "helper.ts")],
    target: "node",
    format: "esm",
    minify: true,
  })
  assert(result.success, `Failed to bundle wallpaper helper:\n${result.logs.map((log) => log.message).join("\n")}`)
  const artifact = result.outputs[0]
  assert(artifact, "Wallpaper helper build produced no output")
  return artifact.text()
}

export async function buildPlugin(): Promise<string> {
  await rm(outDir, { recursive: true, force: true })
  await Promise.all(["locales", "icons"].map((dir) => mkdir(path.join(outDir, dir), { recursive: true })))
  const helperCode = await bundleHelper()
  const appTemplate = await Bun.file(path.join(srcDir, "app.js")).text()
  const placeholder = "__WALLPAPER_HELPER_BASE64__"
  assert(appTemplate.includes(placeholder), "src/app.js is missing __WALLPAPER_HELPER_BASE64__ placeholder")
  const builtApp = appTemplate.replace(placeholder, JSON.stringify(Buffer.from(helperCode, "utf8").toString("base64")))
  await Promise.all([
    ...["plugin.toml", "init.js"].map((file) => copyFile(path.join(srcDir, file), path.join(outDir, file))),
    Bun.write(path.join(outDir, "app.js"), builtApp),
    Bun.write(path.join(outDir, "helper.mjs"), helperCode),
    Bun.write(path.join(outDir, "locales", "en.json"), `${JSON.stringify(en, null, 2)}\n`),
    ...(await readdir(path.join(srcDir, "icons")))
      .filter((file) => file.endsWith(".svg"))
      .map((file) => copyFile(path.join(srcDir, "icons", file), path.join(outDir, "icons", file))),
  ])
  console.log(`Built OpenCode plugin at ${outDir} (helper: ${helperCode.length} bytes).`)
  return outDir
}

if (import.meta.main) {
  await buildPlugin()
}
