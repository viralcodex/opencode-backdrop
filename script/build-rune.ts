import assert from "node:assert/strict"
import { copyFile, mkdir, readdir, rm } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import en from "../src/shared/i18n/en"

const root = fileURLToPath(new URL("..", import.meta.url))
const runeSrcDir = path.join(root, "rune"), outDir = path.join(root, "dist", "rune")

async function bundleHelper(): Promise<string> {
  const result = await Bun.build({
    entrypoints: [path.join(runeSrcDir, "helper.ts")], target: "node", format: "esm", minify: true,
  })
  assert(result.success, `Failed to bundle Rune wallpaper helper:\n${result.logs.map((log) => log.message).join("\n")}`)
  const artifact = result.outputs[0]
  assert(artifact, "Rune helper build produced no output")
  return artifact.text()
}

export async function buildRunePlugin(): Promise<string> {
  await rm(outDir, { recursive: true, force: true })
  await Promise.all(["locales", "icons"].map((dir) => mkdir(path.join(outDir, dir), { recursive: true })))
  const helperCode = await bundleHelper(), appTemplate = await Bun.file(path.join(runeSrcDir, "app.js")).text()
  const placeholder = "__WALLPAPER_HELPER_BASE64__"
  assert(appTemplate.includes(placeholder), "rune/app.js is missing __WALLPAPER_HELPER_BASE64__ placeholder")
  const builtApp = appTemplate.replace(placeholder, JSON.stringify(Buffer.from(helperCode, "utf8").toString("base64")))
  await Promise.all([
    ...["plugin.toml", "init.js"].map((file) => copyFile(path.join(runeSrcDir, file), path.join(outDir, file))),
    Bun.write(path.join(outDir, "app.js"), builtApp),
    Bun.write(path.join(outDir, "helper.mjs"), helperCode),
    Bun.write(path.join(outDir, "locales", "en.json"), `${JSON.stringify(en, null, 2)}\n`),
    ...(await readdir(path.join(runeSrcDir, "icons"))).filter((file) => file.endsWith(".svg"))
      .map((file) => copyFile(path.join(runeSrcDir, "icons", file), path.join(outDir, "icons", file))),
  ])
  console.log(`Built OpenCode (Rune) plugin at ${outDir} (helper: ${helperCode.length} bytes).`)
  return outDir
}

if (import.meta.main) {
  await buildRunePlugin()
}
