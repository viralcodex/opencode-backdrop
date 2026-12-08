import assert from "node:assert/strict"
import { Persistence } from "@opencode-host-persistence"
import { Schema } from "effect"
import { initial, Preferences, StoredPreferences } from "../../src/shared/preferences"

const image = "data:image/png;base64,YWJj"
const upload = { id: "upload:one", name: "one.png", image }
const schema = Persistence.withInitial(StoredPreferences, initial)

const corruptedCases: readonly Record<string, unknown>[] = [
  { tint: 101 },
  { fit: undefined },
  { brightness: "bad" },
  { duration: 0 },
  { strength: "bad" },
  { images: [upload, { id: "bad", name: "", image: "not-an-image" }] },
]

for (const changed of corruptedCases) {
  const saved = {
    enabled: true,
    preset: "custom",
    image,
    imageName: "old.png",
    images: [upload],
    strength: 20,
    fit: "contain",
    ...changed,
  }
  const restored = Schema.decodeUnknownSync(schema)(saved)
  assert.equal(restored.enabled, true)
  assert.equal(restored.preset, "custom")
  assert.deepEqual(restored.images, [{ id: "custom", name: "old.png", image }, upload])

  const written: unknown = Schema.encodeSync(schema)({ ...restored, brightness: 120 })
  assert.ok(typeof written === "object" && written !== null)
  assert.ok(!Object.hasOwn(written, "image"))
  assert.ok(!Object.hasOwn(written, "strength"))
  assert.deepEqual(Schema.decodeUnknownSync(schema)(written).images, restored.images)
}

assert.throws(() => Schema.encodeUnknownSync(Preferences)({ ...initial, tint: 101, images: [upload] }))
assert.throws(() => Schema.encodeUnknownSync(schema)({ ...initial, tint: 101, images: [upload] }))

console.log(
  "Host persistence passed: independent field and per-upload recovery preserve saved uploads and selection; writes stay strict.",
)
