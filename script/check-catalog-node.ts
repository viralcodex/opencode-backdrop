import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"

const NODE_CHECK_TIMEOUT_MS = 30_000
const root = fileURLToPath(new URL("..", import.meta.url))
const scenarioEntry = fileURLToPath(new URL("./node-check/catalog-scenario.ts", import.meta.url))

const bundle = await Bun.build({
  entrypoints: [scenarioEntry],
  target: "node",
  packages: "external",
  format: "esm",
})
assert(bundle.success, "Catalog test bundle failed to build")
const output = bundle.outputs[0]
assert(output, "Catalog test bundle is missing")

const node = Bun.spawn(
  [process.env["NODE_BIN"] ?? "node", "--input-type=module", "--eval", await output.text()],
  { cwd: root, stdout: "pipe", stderr: "pipe" },
)

let timedOut = false
const timer = setTimeout(() => {
  timedOut = true
  node.kill()
}, NODE_CHECK_TIMEOUT_MS)

try {
  const [stdout, stderr, exit] = await Promise.all([
    new Response(node.stdout).text(),
    new Response(node.stderr).text(),
    node.exited,
  ])
  assert(!timedOut, `Node catalog check timed out after ${NODE_CHECK_TIMEOUT_MS}ms`)
  assert.equal(exit, 0, stderr)
  console.log(stdout.trim())
} finally {
  clearTimeout(timer)
  if (node.exitCode === null) {
    node.kill()
  }
}
