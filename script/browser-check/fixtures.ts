export const ONE_BY_ONE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aIOsAAAAASUVORK5CYII="

export const ONE_BY_ONE_PNG_DATA_URL = `data:image/png;base64,${ONE_BY_ONE_PNG_BASE64}`

// Six 32px VP8 frames, red then blue. Avoids live capture timing flakiness in headless Chrome.
export const DETERMINISTIC_WEBM_BASE64 =
  "GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAALHEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHGTbuMU6uEElTDZ1OsggEiTbuMU6uEHFO7a1OsggKx7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBNgIRMYXZmV0GETGF2ZkSJiECCwAAAAAAAFlSua9euAQAAAAAAAE7XgQFzxYgAAAAAAAAAAZyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhAX14QDgkLCBILqBIJqBAlWwhFW5gQFV7oEA7AEAAAAAAAACAAASVMNn0HNzzWPAi2PFiAAAAAAAAAABZ8iYRaOHRU5DT0RFUkSHi0xhdmMgbGlidnB4Z8ihRaOIRFVSQVRJT05Eh5MwMDowMDowMC42MDAwMDAwMDAAH0O2dUE054EAo76BAACAEAMAnQEqIAAgAABHCIWFiJmEiAICAnWqA/gD+gIIWS6QcP79bvP/5G/j50b/yOP//Eqe44nj//xGgKOtgQBkANEBAAEQEAAYAB5X9AwAQQ4A/v1u8//kb+PnRv/I4//8Sp7jieP//EaAo62BAMgA0QEAARAQABgAHlf0DABBDgD+/W7z/+Rv4+dG/8jj//xKnuOJ4//8RoCjr4EBLADRAQABEBAAGAAeV/QMAEEOAP7/TRL//Eqe44nj//xKp/9GCV/GCV/GH94Qo6+BAZAA0QEAARAQABgAHlf0DABBDgD+/00S//xKnuOJ4//8Sqf/Rglfxglfxh/eEKOvgQH0ANEBAAEQEAAYAB5X9AwAQQ4A/v9NEv/8Sp7jieP//Eqn/0YJX8YJX8Yf3hAcU7trkbuPs4EAt4r3gQHxggF38IED"

export function decodeBase64Bytes(encoded: string): Uint8Array<ArrayBuffer> {
  const binary = atob(encoded)
  const bytes = new Uint8Array(new ArrayBuffer(binary.length))
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

export function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message)
  }
}

export function find(selector: string, root: ParentNode = document): HTMLElement | null {
  return root.querySelector<HTMLElement>(selector)
}

export function findVideo(root: ParentNode = document): HTMLVideoElement | null {
  return root.querySelector<HTMLVideoElement>("video")
}

export function findIframe(root: ParentNode = document): HTMLIFrameElement | null {
  return root.querySelector<HTMLIFrameElement>("iframe")
}

export function findInput(selector: string, root: ParentNode = document): HTMLInputElement | null {
  return root.querySelector<HTMLInputElement>(selector)
}

export function findButton(selector: string, root: ParentNode = document): HTMLButtonElement | null {
  return root.querySelector<HTMLButtonElement>(selector)
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

export function setControlValue(
  element: HTMLInputElement | HTMLSelectElement,
  value: string | number,
  eventType: "input" | "change" = "change",
): void {
  element.value = String(value)
  element.dispatchEvent(new Event(eventType, { bubbles: true }))
}

export function pressKey(
  element: Element,
  key: string,
  extra: Partial<KeyboardEventInit> = {},
): void {
  element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra }))
}

export async function waitFor(condition: () => unknown, stage: string, timeoutMs = 2500): Promise<void> {
  const deadline = performance.now() + timeoutMs
  while (!condition()) {
    if (performance.now() > deadline) {
      throw new Error(`Browser check timed out during ${stage}`)
    }
    await new Promise((resolve) => {
      requestAnimationFrame(resolve)
    })
  }
}
