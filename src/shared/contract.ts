export const maxImageMiB = 8
export const maxVideoMiB = 256
export const maxImageBytes = maxImageMiB * 1024 * 1024
export const maxVideoBytes = maxVideoMiB * 1024 * 1024

// Sandbox CSP for self-contained HTML wallpapers (blocks network, fetches, and subframes).
export const htmlSandboxCsp = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:",
  "style-src 'unsafe-inline'", "img-src data: blob:", "font-src data:", "media-src data: blob:",
  "connect-src 'none'", "child-src 'none'", "frame-src 'none'", "object-src 'none'",
  "base-uri 'none'", "form-action 'none'", "sandbox allow-scripts",
].join("; ")

export type ImageRequest = { readonly id: string; readonly version: string }

export type Wallpaper = ImageRequest & {
  readonly title: string
  readonly kind?: "video" | "html"
  readonly animated?: boolean
  readonly poster?: ImageRequest
}

export type CatalogState = {
  readonly folder: string
  readonly folderLabel?: string
  readonly ready: boolean
  readonly images: readonly Wallpaper[]
  readonly error: string
  readonly folderError?: string
}
