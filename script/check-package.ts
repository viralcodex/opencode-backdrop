import assert from "node:assert/strict"
import { builtinModules } from "node:module"
import { fileURLToPath } from "node:url"
import { Script } from "node:vm"
import { Schema } from "effect"
import manifest from "../package.json"

const NpmPackReport = Schema.Array(
  Schema.Struct({
    size: Schema.Number,
    unpackedSize: Schema.Number,
    files: Schema.Array(Schema.Struct({ path: Schema.String })),
  }),
)

for (const [name, version] of [manifest.devDependencies, manifest.peerDependencies].flatMap((dependencies) =>
  Object.entries(dependencies),
)) {
  assert(!/^(?:link:|file:|workspace:)/.test(version), `Local dependency cannot be published: ${name}`)
}

const result = Bun.spawn(["npm", "pack", "--dry-run", "--ignore-scripts", "--json"], {
  cwd: fileURLToPath(new URL("..", import.meta.url)),
  stdout: "pipe",
  stderr: "inherit",
})
const output = await new Response(result.stdout).text()
assert.equal(await result.exited, 0, "npm pack failed")

const reports = Schema.decodeUnknownSync(NpmPackReport)(JSON.parse(output))
const packed = reports[0]
assert(packed, "npm pack returned no package")

const files = packed.files.map((file) => file.path).sort()
const expectedFiles = [
  "LICENSE",
  "README.md",
  "CHANGELOG.md",
  "package.json",
  ...new Set(Object.values(manifest.exports).map((file) => file.replace(/^\.\//, ""))),
].sort()

assert.deepEqual(
  files,
  expectedFiles,
  "Unexpected package contents. Keep local images, tests and build tools out of the release.",
)
assert(packed.unpackedSize < 256 * 1024, "Package exceeds the 256 KiB release budget")

const bundle = await Bun.file(new URL(`../${manifest.exports["./gui-experimental"]}`, import.meta.url)).text()
new Script(bundle, { filename: "gui-experimental.cjs" })

const shared = new Set(["@opencode/plugin/gui", "effect", "solid-js", "solid-js/web", "solid-js/store"])
for (const match of bundle.matchAll(/\brequire\(["']([^"']+)["']\)/g)) {
  const id = match[1]
  assert(id, "Malformed require call in built GUI bundle")
  assert(
    shared.has(id) || builtinModules.includes(id.replace(/^node:/, "")),
    `Unsupported GUI runtime import: ${id}`,
  )
}

console.log(`Package checked: ${files.length} files, ${packed.size} bytes packed.`)
