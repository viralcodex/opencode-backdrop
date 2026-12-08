import { Ipc } from "@opencode/plugin/gui"
import { Schema } from "effect"

export const maxImageMiB = 8
export const maxVideoMiB = 256
export const maxImageBytes = maxImageMiB * 1024 * 1024
export const maxVideoBytes = maxVideoMiB * 1024 * 1024
export const maxImageDimension = 16384
export const maxImagePixels = 64_000_000

export const slideshowMinSeconds = 5
export const slideshowMaxSeconds = 86400

// Shared CSP enforced both as an HTTP response header and via Chromium's iframe `csp` attribute
// (CSP Embedded Enforcement). Blocks subresources, fetches, and prevents navigated external documents
// without matching CSP from rendering. Outbound navigation requests themselves require host-level
// Electron `will-navigate` filtering if untrusted HTML were ever loaded.
export const htmlSandboxCsp = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "connect-src 'none'",
  "child-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "sandbox allow-scripts",
].join("; ")

export const ImageRequest = Schema.Struct({
  id: Schema.String,
  version: Schema.String,
})

export const Wallpaper = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  version: Schema.String,
  kind: Schema.optional(Schema.Literals(["video", "html"])),
  animated: Schema.optional(Schema.Boolean),
  poster: Schema.optional(ImageRequest),
})

export const Catalog = Ipc.define({
  id: "wallpaper.catalog.v7",
  state: Schema.Struct({
    folder: Schema.String,
    folderLabel: Schema.optional(Schema.String),
    ready: Schema.Boolean,
    images: Schema.Array(Wallpaper),
    error: Schema.String,
    folderError: Schema.optional(Schema.String),
  }),
  methods: {
    refresh: { output: Schema.Boolean },
    setFolder: { input: Schema.NonEmptyString, output: Schema.Boolean },
    read: { input: ImageRequest, output: Schema.String },
    source: { input: ImageRequest, output: Schema.String },
  },
})
