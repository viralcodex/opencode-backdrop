import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { maxImageDimension } from "../shared/contract"
import { checkImage, wallpaperBlob } from "./image"
import { animatedImage, checkImageDimensions, StoredImage } from "../shared/image-codec"
import { initial, Preferences } from "../shared/preferences"
import { wallpaperVariableStyle } from "./style"

describe("image validation and animation detection", () => {
  test("accepts supported uploads at the size limit and rejects invalid types or sizes", () => {
    for (const type of ["image/png", "image/jpeg", "image/webp", "image/gif", "image/apng"]) {
      expect(() => {
        checkImage({ type, size: 8 * 1024 * 1024 })
      }).not.toThrow()
    }
    expect(() => {
      checkImage({ type: "image/svg+xml", size: 10 })
    }).toThrow("image.typeError")
    expect(() => {
      checkImage({ type: "image/png", size: 0 })
    }).toThrow("image.sizeError")
    expect(() => {
      checkImage({ type: "image/png", size: 8 * 1024 * 1024 + 1 })
    }).toThrow("image.sizeError")
  })

  test("rejects invalid, fractional, NaN, and oversized decoded bitmap dimensions", () => {
    expect(() => {
      checkImageDimensions(3840, 2160)
    }).not.toThrow()
    for (const [width, height] of [
      [0, 100],
      [-10, 100],
      [Number.NaN, 100],
      [100.5, 100],
      [Number.POSITIVE_INFINITY, 100],
    ] as const) {
      expect(() => {
        checkImageDimensions(width, height)
      }).toThrow("image.decodeError")
    }
    expect(() => {
      checkImageDimensions(maxImageDimension + 1, 100)
    }).toThrow("image.dimensionsError")
    expect(() => {
      checkImageDimensions(10000, 10000)
    }).toThrow("image.dimensionsError")
  })

  test("detects animated WebP, PNG, SVG, GIF, and APNG payloads", () => {
    expect(animatedImage(new Uint8Array(), "image/gif")).toBe(true)
    expect(animatedImage(new Uint8Array(), "image/apng")).toBe(true)
    expect(animatedImage(new Uint8Array(), "image/jpeg")).toBe(false)

    const webp = new Uint8Array(21)
    webp.set(new TextEncoder().encode("VP8X"), 12)
    expect(animatedImage(webp, "image/webp")).toBe(false)
    webp[20] = 2
    expect(animatedImage(webp, "image/webp")).toBe(true)

    const png = new Uint8Array(28)
    const view = new DataView(png.buffer)
    view.setUint32(8, 8)
    view.setUint32(12, 0x6163544c)
    view.setUint32(16, 2)
    expect(animatedImage(png, "image/png")).toBe(true)

    const staticPng = new Uint8Array(20)
    const staticView = new DataView(staticPng.buffer)
    staticView.setUint32(8, 0)
    staticView.setUint32(12, 0x49444154)
    expect(animatedImage(staticPng, "image/png")).toBe(false)

    expect(animatedImage(new TextEncoder().encode('<svg><animate attributeName="x"/></svg>'), "image/svg+xml")).toBe(true)
    expect(
      animatedImage(new TextEncoder().encode("<svg><!-- <animate/> --><rect/></svg>"), "image/svg+xml"),
    ).toBe(false)
  })
})

describe("local wallpaper image persistence and blobs", () => {
  test("rejects non-local and malformed raster data at persistence and blob boundaries", () => {
    for (const image of [
      "https://example.com/wallpaper.png",
      'data:image/png;base64,abc");}body{color:red}',
      "data:image/png;base64,a",
      "data:image/png;base64,====",
      "data:image/png;base64,",
    ]) {
      expect(() =>
        Schema.encodeUnknownSync(Preferences)({
          ...initial,
          images: [{ id: "upload:test", name: "test.png", image }],
        }),
      ).toThrow()
      expect(() => wallpaperBlob(image)).toThrow("image.decodeError")
    }
  })

  test("enforces both encoded and decoded preference size limits", () => {
    const image = `data:image/jpeg;base64,${Buffer.alloc(8 * 1024 * 1024).toString("base64")}`
    expect(Schema.decodeUnknownSync(StoredImage)(image)).toBe(image)
    expect(() =>
      Schema.encodeUnknownSync(Preferences)({
        ...initial,
        preset: "upload:test",
        images: [{ id: "upload:test", name: "test.jpg", image }],
      }),
    ).not.toThrow()
    expect(() =>
      Schema.encodeUnknownSync(Preferences)({
        ...initial,
        images: [{ id: "upload:test", name: "test.jpg", image: `${image.slice(0, -4)}AAAAAAAA` }],
      }),
    ).toThrow()
    const oversizedPng = `data:image/png;base64,${Buffer.alloc(8 * 1024 * 1024 + 1).toString("base64")}`
    expect(() =>
      Schema.encodeUnknownSync(Preferences)({
        ...initial,
        images: [{ id: "upload:test", name: "test.png", image: oversizedPng }],
      }),
    ).toThrow()
  })

  test("renders a large folder image through a short blob URL without changing its bytes", async () => {
    const data = Buffer.alloc(8 * 1024 * 1024, 31)
    const image = `data:image/png;base64,${data.toString("base64")}`
    const blob = wallpaperBlob(image)
    const url = URL.createObjectURL(blob)
    try {
      const css = wallpaperVariableStyle({ ...initial, enabled: true, preset: "file:large.png" }, url)
      expect(css).toContain(`url(${JSON.stringify(url)})`)
      expect(css.length).toBeLessThan(16 * 1024)
      expect(css).not.toContain(image)
      expect(Buffer.from(await blob.arrayBuffer())).toEqual(data)
    } finally {
      URL.revokeObjectURL(url)
    }
  })

  test("decodes local SVG data without accepting it as an uploaded preference", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'
    for (const image of [
      `data:image/svg+xml,${encodeURIComponent(svg)}`,
      `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`,
    ]) {
      expect(() =>
        Schema.encodeUnknownSync(Preferences)({
          ...initial,
          images: [{ id: "upload:test", name: "test.svg", image }],
        }),
      ).toThrow()
      expect(await wallpaperBlob(image).text()).toBe(svg)
    }
    expect(() => wallpaperBlob("data:image/svg+xml,%")).toThrow("image.decodeError")
  })

  test("accepts animated image uploads without converting their bytes", () => {
    for (const type of ["gif", "webp", "apng"]) {
      const data = `data:image/${type};base64,R0lGODlh`
      expect(Schema.decodeUnknownSync(StoredImage)(data)).toBe(data)
      expect(wallpaperBlob(data).type).toBe(`image/${type}`)
    }
  })
})
