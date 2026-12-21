const svgAnimationPattern = /<(?:animate\w*|set)\b|\banimation(?:-[\w-]+)?\s*[:=]/i

function isAnimatedWebp(data: Uint8Array): boolean {
  if (data.length <= 20) {
    return false
  }
  const tag = new TextDecoder().decode(data.subarray(12, 16))
  const flags = data[20]
  return tag === "VP8X" && flags !== undefined && (flags & 2) !== 0
}

function isAnimatedPng(data: Uint8Array): boolean {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  let offset = 8
  while (offset + 12 <= data.length) {
    const length = view.getUint32(offset)
    const type = view.getUint32(offset + 4)
    if (type === 0x6163544c) {
      return offset + 16 <= data.length && view.getUint32(offset + 8) > 1
    }
    if (type === 0x49444154) {
      return false
    }
    offset += length + 12
  }
  return false
}

export function animatedImage(data: Uint8Array, type: string): boolean {
  if (type === "image/gif" || type === "image/apng" || (type === "image/webp" && isAnimatedWebp(data))) {
    return true
  }
  if (type === "image/svg+xml") {
    return svgAnimationPattern.test(new TextDecoder().decode(data).replace(/<!--[\s\S]*?-->/g, ""))
  }
  return type === "image/png" && isAnimatedPng(data)
}
