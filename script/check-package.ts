import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import { Script } from "node:vm"
import ts from "typescript"
import manifest from "../package.json"
function record(value: unknown): asserts value is Record<string, unknown> {
  assert(value !== null && typeof value === "object" && !Array.isArray(value), "Expected an object")
}
for (const [name, version] of [manifest.devDependencies, manifest.peerDependencies]
  .flatMap((dependencies) => Object.entries(dependencies))) {
  assert(!/^(?:link:|file:|workspace:)/.test(version), `Local dependency cannot be published: ${name}`)
}
const result = Bun.spawn(["npm", "pack", "--dry-run", "--ignore-scripts", "--json"], {
  cwd: fileURLToPath(new URL("..", import.meta.url)), stdout: "pipe", stderr: "inherit",
})
const output = await new Response(result.stdout).text()
assert.equal(await result.exited, 0, "npm pack failed")
const reports: unknown = JSON.parse(output)
assert(Array.isArray(reports), "npm pack must return an array")
const packed: unknown = reports[0]
record(packed)
assert(typeof packed["size"] === "number" && typeof packed["unpackedSize"] === "number" && Array.isArray(packed["files"]),
  "npm pack must return sizes and files")
const files = packed["files"].map((file: unknown) => {
  record(file)
  assert(typeof file["path"] === "string", "Package file path must be a string")
  return file["path"]
}).sort()
const nativeFiles = await Array.fromAsync(new Bun.Glob("**/*.{js,toml,json,svg}").scan({
  cwd: fileURLToPath(new URL("../dist/rune", import.meta.url)), onlyFiles: true,
}))
const expectedFiles = [
  "LICENSE", "README.md", "CHANGELOG.md", "package.json",
  ...nativeFiles.map((file) => `dist/rune/${file}`),
  ...new Set(Object.values(manifest.exports).filter((file) => !file.startsWith("./dist/rune/"))
    .map((file) => file.replace(/^\.\//, ""))),
].sort()
assert.deepEqual(files, expectedFiles, "Unexpected package contents. Keep local images, tests and build tools out.")
assert(packed["unpackedSize"] < 512 * 1024, "Package exceeds the 512 KiB release budget")
assert.equal(manifest.exports["./gui-experimental"], "./dist/rune/plugin.toml")
const nativeManifest: unknown = Bun.TOML.parse(await Bun.file(new URL("../dist/rune/plugin.toml", import.meta.url)).text())
record(nativeManifest)
assert.equal(nativeManifest["id"], "wallpaper")
assert(Array.isArray(nativeManifest["capabilities"]) &&
  nativeManifest["capabilities"].every((capability: unknown) => typeof capability === "string"))
assert(nativeManifest["capabilities"].includes("process"), "Native helper requires process access")
assert(nativeManifest["capabilities"].includes("network"), "Native helper RPC requires network access")
for (const entry of [nativeManifest["entry"], nativeManifest["app"]]) {
  assert(typeof entry === "string", "Native plugin entry must be a string")
  assert(nativeFiles.includes(entry), `Missing native plugin entry: ${entry}`)
}
for (const file of nativeFiles.filter((file) => file.endsWith(".js"))) {
  const source = await Bun.file(new URL(`../dist/rune/${file}`, import.meta.url)).text()
  new Script(source, { filename: file })
  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "require") {
      const arg = node.arguments[0]
      assert(arg && ts.isStringLiteral(arg), "Native runtime imports must be literal module names")
      assert(["@opencode/plugin", "@opencode/ui"].includes(arg.text), `Unsupported native runtime import: ${arg.text}`)
    }
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS))
}
console.log(`Package checked: ${files.length} files, ${packed["size"]} bytes packed.`)
