import assert from "node:assert/strict"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { build } from "vite"

const checkout = process.argv[2] ?? process.env["OPENCODE_CHECKOUT"]
assert(checkout, "Pass an OpenCode checkout path, or set OPENCODE_CHECKOUT, to test the real host persistence implementation.")
const host = path.resolve(checkout, "packages/app/src/runtime/persistence/schema.ts")
assert(await Bun.file(host).exists(), `OpenCode persistence source is missing: ${host}`)

const root = fileURLToPath(new URL("..", import.meta.url))
const effect = fileURLToPath(import.meta.resolve("effect"))
const scenarioEntry = path.join(root, "script/preferences-check/scenario.ts")

const result = await build({
  configFile: false,
  logLevel: "error",
  resolve: {
    alias: [
      { find: /^effect$/, replacement: effect },
      { find: /^@opencode-host-persistence$/, replacement: host },
    ],
  },
  build: {
    write: false,
    lib: { entry: scenarioEntry, formats: ["es"] },
    rollupOptions: { external: [effect, "node:assert/strict"] },
  },
})

const bundle = Array.isArray(result) ? result[0] : result
assert(bundle && "output" in bundle, "Preferences check bundle failed to build")
const chunk = bundle.output.find((output) => output.type === "chunk")
assert(chunk?.type === "chunk", "Preferences check bundle chunk missing")
await import(`data:text/javascript;base64,${Buffer.from(chunk.code).toString("base64")}`)
