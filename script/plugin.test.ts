import { expect, test } from "bun:test"
import assert from "node:assert/strict"
import { Script, createContext } from "node:vm"

function list<T>(value: unknown, guard: (item: unknown) => item is T): T[] {
  assert(Array.isArray(value) && value.every(guard))
  return value
}
const strings = (value: unknown): string[] => list(value, (item): item is string => typeof item === "string")
const numbers = (value: unknown): number[] => list(value, (item): item is number => typeof item === "number")

test("native manifest declares the helper's and shader's privileged capabilities", async () => {
  const manifest: unknown = Bun.TOML.parse(await Bun.file(new URL("../src/plugin.toml", import.meta.url)).text())
  assert(manifest !== null && typeof manifest === "object" && "capabilities" in manifest)
  expect(strings(manifest.capabilities)).toEqual(["process", "network", "shaders"])
  expect(manifest).toMatchObject({ contract: "1.22", entry: "init.js", app: "app.js" })
})

// Exercise the native plugin in a fake host, including gallery ownership across repeated toggles.
const harness = `(async () => {
  const slots = [], commands = [], pages = [], dialogs = [], shaders = [], log = [], stores = new Map();
  let dialogCloses = 0;
  const shaderSources = [], uniformSnapshots = [], image = {
    id: "upload:test", name: "test.png", image: "data:image/png;base64,test" };
  function signal() {
    const listeners = []; return { Connect(fn) { listeners.push(fn); }, Version() { return 0; },
      Fire(...args) { listeners.forEach((fn) => fn(...args)); } };
  }
  function store(name, initial) {
    if (!stores.has(name)) {
      let value = name === "preferences" ? { ...initial, enabled: true, preset: image.id, images: [image] } : initial;
      const changed = signal(); stores.set(name, { Get() { return value; }, Set(next) { value = next; changed.Fire(); },
        Version() { return 0; }, Changed: changed });
    }
    return stores.get(name); }
  let route = { kind: "session" }, imageLoads = 0, narrow = false, regionOpen = true, sideWidth = 420;
  const loadSizes = [];
  const routeChanged = signal(), disposing = signal(), tick = () => new Promise((r) => setTimeout(r, 0));
  const colors = { "bg-base": "16", "bg-weak": "08", "surface-1": "19", "surface-2": "1c",
    "border-base": "20", "border-weak": "21", "text-faint": "22", "text-muted": "24",
    "text-weaker": "25", "text-weak": "28", "text-strong": "ee" };
  const services = {
    Store: { Value: store, Memory: store },
    Images: { Load(_src, opts) { loadSizes.push(opts && opts.maxSize); return { id: "image:" + ++imageLoads }; },
      State() { return { status: "loaded" }; },
      Release(id) { log.push("release " + id.id); } },
    Shaders: { Create(src) { shaderSources.push(src); return "shader:1"; },
      Uniforms(values) { uniformSnapshots.push(values.slice()); return "uniforms:1"; },
      SetUniforms(id, values) {
        uniformSnapshots.push(values.slice()); log.push("uniforms " + values.slice(3, 6).map((v) => v.toFixed(3)).join(","));
        return true; },
      Release() { return true; }, ReleaseUniforms() { return true; },
      SetWindowShader(target, spec) { const entry = { target, spec, withdrawn: false }; shaders.push(entry);
        return { Withdraw() { entry.withdrawn = true; } }; } },
    System: { Now() { return 0; } },
    Theme: { Resolve(token) { return "#" + (colors[token] || "00").repeat(3) + "ff"; }, Changed: signal() },
    WebSocket: {}, Workspace: {}, Http: {}, Dialog: { Close() { dialogCloses++; } },
    Toast: { Error(t, d) { log.push("toast " + d); } },
    I18n: { T(key) { return key; }, Has() { return false; } },
    Layout: { Narrow() { return narrow; }, RegionOpen() { return regionOpen; }, SideWidth() { return sideWidth; } },
    App: { Arg() { return null; }, Route() { return route; }, RouteChanged: routeChanged,
      VisibilityChanged: signal(), ReducedMotion() { return false; } }
  };
  module.exports({ services, CreateSignal: signal, Disposing: disposing,
    CreateEditor(initial) { return { Text() { return initial; }, Focused() { return false; }, Version() { return 0; },
      Changed: signal(), Submitted: signal(), FocusChanged: signal(), KeyPressed: signal() }; },
    AddSlot(spec) { slots.push(spec); }, AddCommand(spec) { commands.push(spec); },
    AddSettingsPage(spec) { pages.push(spec); }, AddDialog(spec) { dialogs.push(spec); } });
  await tick(); const view = { dark: true, reducedMotion: false }, beforeTheme = shaders.length;
  const overlay = slots.find((s) => s.at === "window.overlay").render(view, { width: 1200, height: 800 });
  await tick();
  const liveShaders = () => shaders.filter((s) => !s.withdrawn);
  const active = liveShaders().map((s) => ({ target: s.target, uniformId: s.spec.uniformId,
    textures: s.spec.textures.map((t) => ({ image: t.image.id, fit: t.fit })) }));
  const sessionUniforms = uniformSnapshots[uniformSnapshots.length - 1] || [];
  const overlaySlot = slots.find((s) => s.at === "window.overlay");
  sideWidth = 500; overlaySlot.render(view, { width: 1200, height: 800 }); await tick();
  const resizedClip = (uniformSnapshots[uniformSnapshots.length - 1] || []).slice(16, 18);
  regionOpen = false; overlaySlot.render(view, { width: 1200, height: 800 }); await tick();
  const closedClip = (uniformSnapshots[uniformSnapshots.length - 1] || []).slice(16, 18);
  regionOpen = true; narrow = true; overlaySlot.render(view, { width: 1200, height: 800 }); await tick();
  const narrowClip = (uniformSnapshots[uniformSnapshots.length - 1] || []).slice(16, 18);
  narrow = false; route = { kind: "draft" }; routeChanged.Fire(route); await tick();
  const draftClip = (uniformSnapshots[uniformSnapshots.length - 1] || []).slice(16, 18);
  route = { kind: "settings" }; routeChanged.Fire(route);
  const settingsPage = pages[0].render(view), inSettings = liveShaders().length;
  function nodes(node) {
    return !node || typeof node !== "object" ? [] : [node].concat([node.children].flat().flatMap(nodes));
  }
  const pageKeys = nodes(settingsPage).map((n) => n.props && n.props.key).filter(Boolean);
  const enabled = nodes(settingsPage).find((n) => n.props && n.props.key === "sw-enabled");
  const thumbId = nodes(settingsPage).find((n) => n.type === "image").props.image.id;
  for (let i = 0; i < 3; i++) {
    enabled.props.onChange({ checked: false });
    if (!nodes(pages[0].render(view)).some((n) => n.type === "image" && n.props.image.id === thumbId)) {
      throw new Error("Toggle removed a loaded gallery thumbnail");
    }
    enabled.props.onChange({ checked: true }); await tick(); pages[0].render(view);
  }
  const prefs = stores.get("preferences"); prefs.Set({ ...prefs.Get(), fit: "contain" }); await tick();
  const thumbReleasedBeforeDispose = log.includes("release " + thumbId);
  const catalog = stores.get("catalog");
  catalog.Set({ ...catalog.Get(), error: "big.jpg: image.sizeError", images: Array.from({ length: 14 }, (_, idx) => ({
    id: "file:/w/" + idx + ".png", title: "w" + idx, version: "v1",
  })) });
  const errNodes = nodes(pages[0].render(view));
  const errorShown = errNodes.some((n) => n.props && n.props.key === "sec-gallery-error");
  errNodes.find((n) => n.props && n.props.key === "btn-dismiss-error").props.onPress();
  errNodes.find((n) => n.props && n.props.key === "btn-toggle-expand").props.onPress();
  const page1Nodes = nodes(pages[0].render(view));
  const errorAfterDismiss = page1Nodes.some((n) => n.props && n.props.key === "sec-gallery-error");
  const page1Tiles = page1Nodes.filter((n) => n.props && String(n.props.key).startsWith("tile-file:")).length;
  page1Nodes.find((n) => n.props && n.props.key === "btn-page-next").props.onPress();
  const page2Tiles = nodes(pages[0].render(view)).filter((n) => n.props && String(n.props.key).startsWith("tile-file:")).length;
  catalog.Set({ ...catalog.Get(), images: [] });
  route = { kind: "home" }; routeChanged.Fire(route); const onHome = liveShaders().length;
  prefs.Set({ ...prefs.Get(), blur: 12, preset: "upload:second", images: [image, {
    id: "upload:second", name: "second.png", image: "data:image/png;base64,second" }] });
  await tick();
  const switchedTexture = liveShaders().find((s) => s.target === "content").spec.textures[1].image.id;
  const pickerNodes = nodes(dialogs[0].render(view));
  pickerNodes.find((n) => n.props && n.props.key === "pick-opt-" + image.id).props.onPress();
  pickerNodes.find((n) => n.props && n.props.key === "picker-toggle").props.onPress();
  pickerNodes.find((n) => n.props && n.props.key === "picker-toggle").props.onPress();
  const pickerClosedOnActions = dialogCloses;
  const lastUniforms = uniformSnapshots[uniformSnapshots.length - 1] || []; disposing.Fire();
  const slashArguments = Boolean(commands.find((c) => c.slash && c.slash.name === "wallpaper").slash.arguments);
  return { pages: pages.map((p) => p.id), commands: commands.map((c) => c.slash && c.slash.name), slashArguments,
    overlay, active, inSettings, onHome, settingsPage: Boolean(settingsPage), pageKeys, pickerClosedOnActions,
    errorShown, errorAfterDismiss, page1Tiles, page2Tiles,
    thumbReleasedBeforeDispose, loadSizes, switchedTexture, beforeTheme, shaderSources, sessionUniforms,
    resizedClip, closedClip, narrowClip, draftClip, lastUniforms, log };
})()`

test("native plugin draws content with a sidebar guard, hidden in Settings", async () => {
  const schedule = (fn: () => unknown): void => {
    void Promise.resolve().then(fn)
  }
  const context = createContext({
    require: (id: string) => {
      if (id === "@opencode/plugin") {
        return { defineWindow: (setup: unknown) => setup }
      }
      if (id === "@opencode/ui") {
        return new Proxy({}, { get: (_target, name) =>
          (props: unknown, children: unknown) => ({ type: String(name), props, children }) })
      }
      throw new Error(`Unexpected native module: ${id}`)
    },
    module: { exports: undefined },
    task: { spawn: schedule, defer: schedule, delay() { return 0 }, cancel() {} }, setTimeout, clearTimeout,
  })
  new Script(await Bun.file(new URL("../src/init.js", import.meta.url)).text(), { filename: "src/init.js" })
    .runInContext(context)
  const pending: unknown = new Script(harness, { filename: "harness.js" }).runInContext(context)
  const registered: unknown = await pending
  expect(registered).toMatchObject({
    pages: ["wallpaper"], commands: [undefined, "wallpaper"], overlay: null,
    active: [
      { target: "content", uniformId: "uniforms:1", textures: [
        { image: "image:1", fit: "fill" }, { image: "image:1", fit: "fill" },
      ] },
      { target: "sidebar", uniformId: "uniforms:1", textures: [] },
    ],
    inSettings: 0, onHome: 2, settingsPage: true, beforeTheme: 0, slashArguments: false,
    thumbReleasedBeforeDispose: false, pickerClosedOnActions: 0, errorShown: true, errorAfterDismiss: false,
    page1Tiles: 11, page2Tiles: 3,
  })
  assert(registered !== null && typeof registered === "object")
  assert("log" in registered && "shaderSources" in registered && "lastUniforms" in registered
    && "sessionUniforms" in registered && "pageKeys" in registered && "loadSizes" in registered
    && "switchedTexture" in registered)
  const log = strings(registered.log), shaderSources = strings(registered.shaderSources)
  const lastUniforms = numbers(registered.lastUniforms), sessionUniforms = numbers(registered.sessionUniforms)
  const pageKeys = strings(registered.pageKeys)
  const loadSizes = numbers(registered.loadSizes)
  expect(loadSizes).toContain(360)
  expect(loadSizes).toContain(3840)
  expect(registered.switchedTexture).not.toBe("image:1")
  expect(log.filter((line) => line.startsWith("toast "))).toEqual([])
  expect(log).toContain("release image:2")
  expect(pageKeys).toContain("sec-gallery")
  expect(pageKeys).toContain("blur-ctrl")
  expect(pageKeys).not.toContain("sec-preview")
  expect(log).toContain("uniforms 0.086,0.086,0.086")
  // No fixed gutter UV samples: theme uniforms supply stable backgrounds during scrolling.
  expect(shaderSources).toHaveLength(2)
  for (const shader of shaderSources) {
    const samples = [...shader.matchAll(/rune_sample(?:_srgb)?\(([^)]*)\)/g)]
    expect(samples.length).toBeGreaterThan(0)
    for (const match of samples) {
      expect(["in.uv", "uv"].includes(match[1]?.trim() ?? "")).toBe(true)
    }
  }
  expect(shaderSources[0]).toContain("in_wordmark_block")
  expect(shaderSources[0]).toContain("sample_wall_blurred")
  expect(shaderSources[0]).toContain("touches_bg")
  expect(shaderSources[0]).toContain("in_right_panel")
  expect(shaderSources[1]).toContain("rune_param(7u)")
  expect(shaderSources[1]).toContain("2.0 / 255.0")
  expect(lastUniforms).toHaveLength(21)
  expect(sessionUniforms.slice(16, 18)).toEqual([432, 1]) // session clip (420 + 12pt inset/gutter) + regionOpen
  expect(registered).toMatchObject({
    resizedClip: [512, 1], closedClip: [512, 0], narrowClip: [0, 0], draftClip: [0, 0],
  })
  const [keepLo, keepHi] = lastUniforms.slice(6, 8)
  assert(typeof keepLo === "number" && typeof keepHi === "number")
  expect(keepLo).toBeGreaterThan(0)
  expect(keepLo).toBeLessThan(keepHi)
  expect(keepHi).toBeLessThan(Math.sqrt(3) / 255)
  expect(lastUniforms.slice(8, 11)).toEqual([25 / 255, 25 / 255, 25 / 255]) // surface-1
  expect(lastUniforms.slice(11, 14)).toEqual([238 / 255, 238 / 255, 238 / 255]) // text-strong
  expect(lastUniforms[14]).toBe(1) // isHome
  expect(lastUniforms[15]).toBe(12) // blur
  expect(lastUniforms.slice(16, 18)).toEqual([0, 0]) // rightClip/regionOpen are 0 on home
  expect(lastUniforms.slice(18, 21)).toEqual([8 / 255, 8 / 255, 8 / 255]) // bg-weak gutter color
})
