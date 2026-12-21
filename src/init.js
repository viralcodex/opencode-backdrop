const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

const MAX_IMAGE_MIB = 8;
const MAX_VIDEO_MIB = 256;
const SLIDESHOW_MIN = 5;
const SLIDESHOW_MAX = 86400;
const MAX_UPLOADED_IMAGES = 32;
const MAX_TOTAL_UPLOADED_BYTES = 32 * 1024 * 1024;
const COLLAPSED_TILE_LIMIT = 5;
const EXPANDED_PAGE_LIMIT = 11; // 4 rows of 3 tiles minus the "+" upload tile; stays well under host image handle cap.
const SLIDER_TRACK_W = 160;
const SLIDER_THUMB_W = 14;
const MAX_TEXTURE_SIZE = 3840;
const THUMB_TEXTURE_SIZE = 360;
const FADE_SECONDS = 0.8;
const SIDE_PANEL_CLIP_PAD = 12; // 8pt outer right inset + half the 8pt gutter between main and side panels.
const WALLPAPER_OFF_ID = "off";
const WALLPAPER_EXT_RE = /\.(?:png|jpe?g|webp|svg|gif|apng|mp4|webm|html?)$/i;

const DEFAULT_PREFS = Object.freeze({
  enabled: false, preset: "", images: [], tint: 80, brightness: 100, blur: 0, fit: "cover",
  slideshow: false, duration: 60, transition: "fade",
});

// Uniform layout (21 floats, shared by WALLPAPER_SHADER and SIDEBAR_GUARD_SHADER):
// 0 tint (0..1), 1 brightness, 2 crossfade, 3..5 bg-base RGB, 6..7 keepLo/keepHi,
// 8..10 surface-1 RGB, 11..13 text-strong RGB, 14 isHome (1 on home/draft, 0 on session),
// 15 blur (0..20pt), 16 rightClip (side-panel width + 12pt gutter pad on session, 0 elsewhere),
// 17 regionOpen (1 when Layout.RegionOpen() is true, 0 otherwise), 18..20 bg-weak RGB (gutter color).
// Colors come from theme uniforms rather than sampled gutter pixels so partial scroll repaints never flicker.
const WALLPAPER_SHADER = `
fn sample_wall(uv: vec2<f32>) -> vec4<f32> {
  let clamped = clamp(uv, vec2<f32>(0.0005), vec2<f32>(0.9995));
  let mix_t = rune_param(2u);
  if (mix_t >= 0.999) { return rune_tex1_srgb(clamped); }
  if (mix_t <= 0.001) { return rune_tex0_srgb(clamped); }
  return mix(rune_tex0_srgb(clamped), rune_tex1_srgb(clamped), mix_t);
}

// 17-tap golden-angle Vogel disk Gaussian blur (zero extra taps when blur == 0).
fn sample_wall_blurred(uv: vec2<f32>) -> vec4<f32> {
  let radius = rune_param(15u);
  if (radius <= 0.01) { return sample_wall(uv); }
  let px = vec2<f32>(radius * u_rune.scale) / max(u_rune.pixel_size, vec2<f32>(1.0));
  let mix_t = rune_param(2u);
  var sum = sample_wall(uv);
  var total = 1.0;
  for (var i = 0u; i < 16u; i += 1u) {
    let t = sqrt((f32(i) + 0.5) / 16.0);
    let a = f32(i) * 2.3999632;
    let w = exp(-2.5 * t * t);
    let p = clamp(uv + vec2<f32>(cos(a), sin(a)) * (t * px), vec2<f32>(0.0005), vec2<f32>(0.9995));
    // Branchless mix avoids Apple AGX compiler CFG blow-up when unrolling the 16-tap loop.
    sum += mix(rune_tex0_srgb(p), rune_tex1_srgb(p), mix_t) * w;
    total += w;
  }
  return sum / total;
}

fn luma_step(src: vec3<f32>, bg: vec3<f32>) -> f32 {
  let dark = (bg.r + bg.g + bg.b) < 1.5;
  let luma = (src.r + src.g + src.b) / 3.0;
  let bg_luma = (bg.r + bg.g + bg.b) / 3.0;
  return select(bg_luma - luma, luma - bg_luma, dark);
}

fn is_wordmark_shade(uv: vec2<f32>, bg: vec3<f32>, surface1: vec3<f32>) -> bool {
  let raw = rune_sample(uv);
  if (raw.a < 0.999) { return false; }
  let src = rune_to_srgb(raw).rgb;
  let chroma = max(src.r, max(src.g, src.b)) - min(src.r, min(src.g, src.b));
  if (chroma >= 0.005 || distance(src, surface1) <= 0.005) { return false; }
  let step = luma_step(src, bg);
  return step > 0.010 && step < 0.088;
}

fn has_span(uv: vec2<f32>, delta: vec2<f32>, bg: vec3<f32>, s1: vec3<f32>) -> bool {
  let p1 = is_wordmark_shade(uv + delta * 0.5, bg, s1);
  let m1 = is_wordmark_shade(uv - delta * 0.5, bg, s1);
  return (p1 && m1)
    || (p1 && is_wordmark_shade(uv + delta, bg, s1))
    || (m1 && is_wordmark_shade(uv - delta, bg, s1));
}

// Wordmark bars are >=11pt thick and >=33pt long; requiring >=7pt thickness in both axes and >=20pt
// continuous length in at least one axis covers every wordmark pixel while excluding 1px borders and 18x18pt icons.
fn in_wordmark_block(uv: vec2<f32>, bg: vec3<f32>, surface1: vec3<f32>) -> bool {
  let px = vec2<f32>(u_rune.scale) / max(u_rune.pixel_size, vec2<f32>(1.0));
  if (!has_span(uv, vec2<f32>(7.0 * px.x, 0.0), bg, surface1)
    || !has_span(uv, vec2<f32>(0.0, 7.0 * px.y), bg, surface1)) {
    return false;
  }
  return has_span(uv, vec2<f32>(20.0 * px.x, 0.0), bg, surface1)
    || has_span(uv, vec2<f32>(0.0, 20.0 * px.y), bg, surface1);
}

fn is_bg(uv: vec2<f32>, bg: vec3<f32>) -> bool {
  let raw = rune_sample(uv);
  return raw.a >= 0.999 && distance(rune_to_srgb(raw).rgb, bg) <= 0.0025;
}

fn touches_bg(uv: vec2<f32>, bg: vec3<f32>) -> bool {
  let step = vec2<f32>(u_rune.scale) / max(u_rune.pixel_size, vec2<f32>(1.0));
  return is_bg(uv + vec2<f32>(step.x, 0.0), bg) || is_bg(uv - vec2<f32>(step.x, 0.0), bg)
    || is_bg(uv + vec2<f32>(0.0, step.y), bg) || is_bg(uv - vec2<f32>(0.0, step.y), bg);
}

fn is_gutter(uv: vec2<f32>, bg_weak: vec3<f32>) -> bool {
  let tex_px = uv * u_rune.pixel_size - u_rune.layer_offset;
  if (tex_px.x < 0.0 || tex_px.y < 0.0 || tex_px.x > u_rune.layer_size.x || tex_px.y > u_rune.layer_size.y) {
    return false;
  }
  let raw = rune_sample(uv);
  return raw.a < 0.5 || distance(rune_to_srgb(raw).rgb, bg_weak) <= 0.012;
}

fn in_right_panel(uv: vec2<f32>, right_clip: f32) -> bool {
  if (right_clip <= 0.5 || (1.0 - uv.x) * u_rune.size.x > right_clip) { return false; }
  if (rune_param(17u) > 0.5) { return true; }
  // Work around host Layout.RegionOpen() ignoring sharedSidePanel: verify the 8pt vertical gutter.
  let bg_weak = vec3<f32>(rune_param(18u), rune_param(19u), rune_param(20u));
  let gutter_u = 1.0 - right_clip / max(u_rune.size.x, 1.0);
  let y1 = clamp(uv.y, 0.12, 0.88);
  let y2 = select(y1 + 0.18, y1 - 0.18, y1 > 0.5);
  return is_gutter(vec2<f32>(gutter_u, y1), bg_weak) && is_gutter(vec2<f32>(gutter_u, y2), bg_weak);
}

const AA_MAX_DELTA: f32 = 0.42; // Max channel delta from bg-base treated as an anti-aliased glyph/icon fringe.

@fragment
fn fs_main(in: RuneShaderIn) -> @location(0) vec4<f32> {
  let raw = rune_sample(in.uv);
  // Keep transparent pixels and the right side panel (Context, Changes, Files, Browser, Terminal) plain.
  if (raw.a < 0.999 || in_right_panel(in.uv, rune_param(16u))) { return raw; }
  let src = rune_to_srgb(raw).rgb;
  let bg = vec3<f32>(rune_param(3u), rune_param(4u), rune_param(5u));
  let d = distance(src, bg);
  let keep = smoothstep(rune_param(6u), rune_param(7u), d);
  var is_wordmark = false;
  // On home/draft, lift only thick blocky wordmark strokes toward text-strong (never 1px borders or small icons).
  if (rune_param(14u) > 0.5 && keep > 0.5 && in.uv.y < 0.65) {
    let surface1 = vec3<f32>(rune_param(8u), rune_param(9u), rune_param(10u));
    is_wordmark = is_wordmark_shade(in.uv, bg, surface1) && in_wordmark_block(in.uv, bg, surface1);
  }
  let delta = src - bg;
  let max_delta = max(abs(delta.r), max(abs(delta.g), abs(delta.b)));
  let aa_fringe = keep >= 0.999 && !is_wordmark && max_delta < AA_MAX_DELTA && touches_bg(in.uv, bg);
  // Skip wallpaper texture + blur taps completely for opaque UI pixels (sidebar, cards, solid text).
  if (keep >= 0.999 && !is_wordmark && !aa_fringe) { return raw; }
  let wall = sample_wall_blurred(in.uv);
  let lit = clamp(wall.rgb * rune_param(1u), vec3<f32>(0.0), vec3<f32>(1.0));
  let base = mix(bg, lit, wall.a * (1.0 - rune_param(0u)));
  if (aa_fringe) {
    // Re-composite anti-aliased glyph/icon fringes over the wallpaper instead of leaving dark bg halos.
    let a = clamp(max_delta / AA_MAX_DELTA, 0.0, 1.0);
    let fg_est = clamp(bg + delta / max(a, 0.001), vec3<f32>(0.0), vec3<f32>(1.0));
    return rune_from_srgb(vec4<f32>(mix(base, fg_est, a), 1.0));
  }
  var fg = src;
  if (is_wordmark) {
    let step = luma_step(src, bg);
    let text_strong = vec3<f32>(rune_param(11u), rune_param(12u), rune_param(13u));
    let strength = clamp((step - 0.010) / 0.055, 0.0, 1.0);
    fg = mix(base, text_strong, mix(0.28, 0.85, strength));
  }
  let layered = clamp(base + delta, vec3<f32>(0.0), vec3<f32>(1.0));
  return rune_from_srgb(vec4<f32>(mix(layered, fg, keep), 1.0));
}
`;

// Runs on "sidebar" before "content" composites it: an imperceptible 2/255 blue nudge marks sidebar
// pixels that could collide with bg-base (hovered rows, AMOLED black) or the home wordmark band.
const SIDEBAR_GUARD_SHADER = `
@fragment
fn fs_main(in: RuneShaderIn) -> @location(0) vec4<f32> {
  let raw = rune_sample(in.uv);
  if (raw.a < 0.999) { return raw; }
  let src = rune_to_srgb(raw).rgb;
  let bg = vec3<f32>(rune_param(3u), rune_param(4u), rune_param(5u));
  let d = distance(src, bg);
  let dark = (bg.r + bg.g + bg.b) < 1.5;
  let luma = (src.r + src.g + src.b) / 3.0;
  let bg_luma = (bg.r + bg.g + bg.b) / 3.0;
  let step = select(bg_luma - luma, luma - bg_luma, dark);
  let chroma = max(src.r, max(src.g, src.b)) - min(src.r, min(src.g, src.b));
  let near_bg = d < rune_param(7u) + 0.006;
  let in_wordmark_band = rune_param(14u) > 0.5 && chroma < 0.006 && step > 0.008 && step < 0.095;
  if (near_bg || in_wordmark_band) {
    let dir = select(1.0, -1.0, src.b > 0.5);
    let safe = vec3<f32>(src.r, src.g, clamp(src.b + dir * (2.0 / 255.0), 0.0, 1.0));
    return rune_from_srgb(vec4<f32>(safe, 1.0));
  }
  return raw;
}
`;

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function stripExtension(name) {
  const base = (String(name || "").split(/[\\/]/).pop() || String(name || "")).trim();
  return base.replace(WALLPAPER_EXT_RE, "") || base;
}

const filenameKey = (name) => stripExtension(name).normalize("NFC").toLowerCase();

function imageBase64Body(dataUrl) {
  const idx = String(dataUrl || "").indexOf(",");
  return idx === -1 ? "" : dataUrl.slice(idx + 1);
}

function base64ByteSize(body) {
  if (!body) { return 0; }
  const pad = body.endsWith("==") ? 2 : body.endsWith("=") ? 1 : 0;
  return Math.floor((body.length / 4) * 3) - pad;
}

const isUploadId = (id) => id === "custom" || (typeof id === "string" && id.startsWith("upload:"));

function fileNameFromId(id) {
  if (typeof id !== "string" || !id.startsWith("file:")) { return ""; }
    try { return decodeURIComponent(id.slice(5)); }
    catch { return id.slice(5); }
}

const isLiveChoice = (choice) => Boolean(choice && (choice.kind !== undefined || choice.animated === true));

function parseHexColor(hex) {
  const match = /^#([0-9a-f]{6})/i.exec(String(hex || ""));
  if (!match) { return null; }
  const value = parseInt(match[1], 16);
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
}

function normalizePreferences(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const bounded = (key, min, max) =>
    typeof src[key] === "number" && Number.isFinite(src[key])
      ? clamp(Math.round(src[key]), min, max)
      : DEFAULT_PREFS[key];
  const images = Array.isArray(src.images) ? src.images.filter((item) =>
    item && typeof item === "object" && typeof item.id === "string" &&
    typeof item.name === "string" && typeof item.image === "string" && item.image.length > 0) : [];
  return {
    enabled: Boolean(src.enabled), preset: typeof src.preset === "string" ? src.preset : "", images,
    tint: bounded("tint", 0, 100), brightness: bounded("brightness", 25, 150), blur: bounded("blur", 0, 20),
    fit: src.fit === "contain" ? "contain" : "cover",
    slideshow: Boolean(src.slideshow),
    duration: bounded("duration", SLIDESHOW_MIN, SLIDESHOW_MAX),
    transition: src.transition === "none" ? "none" : "fade",
  };
}

function toChars(text) {
  const norm = String(text || "").normalize("NFC").toLowerCase();
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    return Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(norm), (s) => s.segment);
  }
  return Array.from(norm);
}

function matchesSubsequence(title, query) {
  const needle = toChars(String(query || "").trim());
  if (!needle.length) { return true; }
  let matched = 0;
  for (const ch of toChars(title)) {
    if (ch === needle[matched]) {
      matched++;
      if (matched === needle.length) { return true; }
    }
  }
  return false;
}

module.exports = plugin.defineWindow(function (ctx) {
  const { Store, Http, Images, Workspace, Layout, Dialog, Toast, I18n, App, System, Shaders, Theme } = ctx.services;
  const Ws = ctx.services.WebSocket;

  const translationDefaults = {
    "folders.description": { maxImageMiB: MAX_IMAGE_MIB, maxVideoMiB: MAX_VIDEO_MIB },
    "image.sizeError": { maxImageMiB: MAX_IMAGE_MIB },
    "image.videoSizeError": { maxVideoMiB: MAX_VIDEO_MIB },
    "duration.description": { min: SLIDESHOW_MIN, max: SLIDESHOW_MAX },
  };

  function t(key, args) {
    const defaults = translationDefaults[key];
    const merged = defaults || args ? Object.assign({}, defaults, args) : undefined;
    return I18n.T(key, merged);
  }

  function formatError(err, fallbackKey) {
    const raw = err instanceof Error ? err.message : String(err || "");
    const clean = raw.replace(/^(?:WallpaperError|Error):\s*/, "").trim();
    if (clean && I18n.Has(clean)) { return t(clean); }
    return t(fallbackKey || "image.readError") + (clean ? " " + clean : "");
  }

  function formatCatalogError(raw) {
    return String(raw || "").split("\n").filter(Boolean).map((line) => {
      const trimmed = line.trim();
      if (I18n.Has(trimmed)) { return t(trimmed); }
      const sep = trimmed.lastIndexOf(": ");
      const code = sep === -1 ? "" : trimmed.slice(sep + 2).replace(/^(?:WallpaperError|Error):\s*/, "");
      return sep !== -1 && I18n.Has(code) ? trimmed.slice(0, sep) + ": " + t(code) : trimmed;
    }).join("\n");
  }

  const prefsStore = Store.Value("preferences", DEFAULT_PREFS);
  const folderStore = Store.Value("folder", "");
  const catalogStore = Store.Memory("catalog", {
    folder: "", folderLabel: "", ready: false, images: [], error: "", folderError: "",
    helperReady: false, helperError: "", apiPort: 0, apiToken: "",
  });

  const redraw = ctx.CreateSignal();
  const themeSignal = ctx.CreateSignal();
  let disposed = false;
  let windowVisible = true;
  let windowWidth = 0, windowHeight = 0;

  async function waitForHelperEndpoint(maxWaitMs) {
    const start = Date.now();
    while (!disposed) {
      const cat = catalogStore.Get() || {};
      if (cat.apiPort && cat.apiToken) { return { port: cat.apiPort, token: cat.apiToken }; }
      if (cat.helperError) { throw new Error(cat.helperError); }
      if (Date.now() - start >= (maxWaitMs || 10000)) { throw new Error("folders.unavailable"); }
      await task.wait(0.05);
    }
    throw new Error("image.readError");
  }

  async function callHelper(method, params, timeoutMs) {
    if (disposed) { throw new Error("image.readError"); }
    const endpoint = await waitForHelperEndpoint(timeoutMs || 10000);
    const res = await Http.FetchAsync({
      method: "POST",
      url: "http://127.0.0.1:" + endpoint.port + "/rpc",
      headers: { Authorization: "Bearer " + endpoint.token, "Content-Type": "application/json" },
      body: JSON.stringify({ method, params: params || {} }),
      timeout: Math.ceil((timeoutMs || 15000) / 1000),
    });
    if (!res.ok) { throw new Error(res.error || "image.readError"); }
    let parsed;
    try { parsed = JSON.parse(res.text || "{}"); }
    catch { throw new Error("image.readError"); }
    if (!parsed.ok) { throw new Error(parsed.error || "image.readError"); }
    return parsed.result;
  }

  const getPrefs = () => normalizePreferences(prefsStore.Get());

  function updatePrefs(mutator) {
    const next = getPrefs();
    mutator(next);
    prefsStore.Set(next);
  }

  const setPref = (key, value) => updatePrefs((draft) => { draft[key] = value; });

  function getAllWallpapers() {
    const cat = catalogStore.Get() || {};
    const files = Array.isArray(cat.images) ? cat.images : [];
    const uploads = getPrefs().images.map((item) => ({
      id: item.id, title: stripExtension(item.name) || t("image.custom"), version: "custom",
      image: item.image, animated: Boolean(item.animated),
    }));
    return files.concat(uploads);
  }

  const choiceTitle = (choice) => choice ? choice.title || (isUploadId(choice.id) ? t("image.custom") : "") : "";

  let autoSlideId = null, slideTimer = null;

  function getSelectedChoice() {
    const prefs = getPrefs();
    if (!prefs.enabled) { return null; }
    const list = getAllWallpapers();
    if (prefs.slideshow) {
      return list.find((i) => i.id === autoSlideId) || list.find((i) => i.id === prefs.preset) || list[0] || null;
    }
    return list.find((i) => i.id === prefs.preset) || null;
  }

  function clearSlideTimer() {
    if (slideTimer !== null) { clearTimeout(slideTimer); }
    slideTimer = null;
  }

  function scheduleSlideshow() {
    clearSlideTimer();
    const prefs = getPrefs();
    const current = getSelectedChoice();
    if (disposed || !windowVisible || !prefs.enabled || !prefs.slideshow || !current || getAllWallpapers().length < 2) { return; }
    slideTimer = setTimeout(() => {
      slideTimer = null;
      if (disposed || !windowVisible) { return; }
      const latest = getAllWallpapers();
      if (latest.length < 2) { return; }
      const next = latest[(latest.findIndex((i) => i.id === current.id) + 1) % latest.length];
      if (next) {
        autoSlideId = next.id;
        syncActiveMedia();
        redraw.Fire();
        scheduleSlideshow();
      }
    }, prefs.duration * 1000);
  }

  function selectWallpaper(id) {
    autoSlideId = null;
    updatePrefs((draft) => {
      draft.enabled = id !== WALLPAPER_OFF_ID;
      if (draft.enabled) { draft.preset = id; }
    });
  }

  function setEnabled(enabled) {
    autoSlideId = null;
    const list = getAllWallpapers();
    updatePrefs((draft) => {
      const next = list.find((i) => i.id === draft.preset) || list[0];
      draft.enabled = Boolean(enabled && next);
      if (draft.enabled) { draft.preset = next.id; }
    });
  }

  // --- Shared image refcounting, live media streaming, and window shaders ---
  let activeKey = "", activeLoadSeq = 0, activeTexture = null;
  let fadeFromTexture = null, fadeMix = 1, fadeTimer = null;
  let liveHandle = null, liveRetryTimer = null;
  let liveError = "";
  let themeBackground = null;
  let shaderId = null, sidebarShaderId = null;
  let shaderFailed = false;
  let uniformsId = null;
  let shaderContribution = null, sidebarContribution = null;
  let shaderBinding = null;

  // Images.Load deduplicates by source, so gallery tiles, active wallpaper, and fades share refcounts.
  const imageRefs = new Map();
  const imageSources = new Map();

  function loadImage(source, maxSize, cacheKey) {
    const size = maxSize || MAX_TEXTURE_SIZE;
    const key = size + ":" + cacheKey;
    let entry = imageSources.get(key);
    if (!entry) {
      try {
        const image = Images.Load(source, { maxSize: size });
        if (!image) { return null; }
        entry = imageRefs.get(image);
        if (!entry) {
          entry = { image, key, refs: 0 };
          imageSources.set(key, entry);
          imageRefs.set(image, entry);
        }
      } catch { return null; }
    }
    entry.refs++;
    return entry.image;
  }

  function releaseTexture(texture) {
    if (texture === null || (liveHandle && liveHandle.surface === texture)) { return; }
    const entry = imageRefs.get(texture);
    if (entry) {
      entry.refs--;
      if (entry.refs > 0) { return; }
      imageSources.delete(entry.key);
    }
    imageRefs.delete(texture);
    Images.Release(texture);
  }

  const routeKind = () => (App.Route() || {}).kind;
  const routeShowsWallpaper = () => ["home", "draft", "session"].includes(routeKind());
  const cancelTask = (timer) => { if (timer !== null) { task.cancel(timer); } };
  const withdraw = (contribution) => { if (contribution) { contribution.Withdraw(); } };

  let sideClipKey = "0,0";
  let themeBgWeak = [0, 0, 0];
  function sidePanelState() {
    if (routeKind() !== "session" || (Layout.Narrow && Layout.Narrow())) { return [0, 0]; }
    const open = Layout.RegionOpen && Layout.RegionOpen() ? 1 : 0;
    const width = Layout.SideWidth ? Layout.SideWidth() : 0;
    const clip = typeof width === "number" && Number.isFinite(width) && width > 0 ? width + SIDE_PANEL_CLIP_PAD : 0;
    return [clip, open];
  }

  function shaderUniforms() {
    const prefs = getPrefs();
    const isHome = ["home", "draft"].includes(routeKind()) ? 1 : 0;
    return [clamp(prefs.tint / 100, 0, 1), clamp(prefs.brightness / 100, 0.25, 1.5), clamp(fadeMix, 0, 1)]
      .concat(themeBackground, [isHome, clamp(prefs.blur, 0, 20)], sidePanelState(), themeBgWeak);
  }

  function withdrawShader() {
    withdraw(shaderContribution);
    withdraw(sidebarContribution);
    shaderContribution = null;
    sidebarContribution = null;
    shaderBinding = null;
  }

  function applyShader() {
    if (disposed) { return; }
    const prefs = getPrefs();
    if (!prefs.enabled || activeTexture === null || themeBackground === null || !routeShowsWallpaper()) { return withdrawShader(); }
    if (!shaderId && !shaderFailed) {
      shaderId = Shaders.Create(WALLPAPER_SHADER);
      sidebarShaderId = shaderId ? Shaders.Create(SIDEBAR_GUARD_SHADER) : null;
      uniformsId = Shaders.Uniforms(shaderUniforms());
      if (!shaderId || !sidebarShaderId) {
        if (shaderId) {
          Shaders.Release(shaderId);
          shaderId = null;
        }
        shaderFailed = true;
        Toast.Error(t("title"), t("shader.unavailable"));
      }
    }
    if (!shaderId) { return; }
    const from = fadeFromTexture !== null && fadeMix < 1 ? fadeFromTexture : activeTexture;
    const fit = prefs.fit === "contain" ? "fit" : "fill";
    if (uniformsId) { Shaders.SetUniforms(uniformsId, shaderUniforms()); }
    if (uniformsId && shaderBinding && [from, activeTexture, fit].every((value, index) => shaderBinding[index] === value)) {
      return;
    }
    const previous = shaderContribution;
    const previousSidebar = sidebarContribution;
    const uniformProps = uniformsId ? { uniformId: uniformsId } : { uniforms: shaderUniforms() };
    shaderContribution = Shaders.SetWindowShader("content", Object.assign({
      shader: shaderId, textures: [{ image: from, fit }, { image: activeTexture, fit }], order: 0,
    }, uniformProps));
    sidebarContribution = sidebarShaderId
      ? Shaders.SetWindowShader("sidebar", Object.assign({ shader: sidebarShaderId, textures: [], order: 0 }, uniformProps))
      : null;
    withdraw(previous);
    withdraw(previousSidebar);
    shaderBinding = [from, activeTexture, fit];
  }

  function stopFade() {
    cancelTask(fadeTimer);
    fadeTimer = null;
    if (fadeFromTexture !== null && fadeFromTexture !== activeTexture) { releaseTexture(fadeFromTexture); }
    fadeFromTexture = null;
    fadeMix = 1;
  }

  function startFade(previous) {
    const prefs = getPrefs();
    const reduced = App.ReducedMotion && App.ReducedMotion();
    if (previous === null || !routeShowsWallpaper() || !prefs.slideshow || prefs.transition !== "fade" || reduced) {
      if (previous !== null) { releaseTexture(previous); }
      return applyShader();
    }
    fadeFromTexture = previous;
    fadeMix = 0;
    const started = System.Now();
    applyShader();
    function step() {
      fadeTimer = null;
      if (disposed) { return; }
      fadeMix = clamp((System.Now() - started) / (FADE_SECONDS * 1000), 0, 1);
      if (uniformsId) {
        const values = shaderUniforms();
        values[2] = fadeMix * fadeMix * (3 - 2 * fadeMix);
        Shaders.SetUniforms(uniformsId, values);
      } else { applyShader(); }
      if (fadeMix < 1) {
        fadeTimer = task.delay(1 / 60, step);
        return;
      }
      stopFade();
      applyShader();
    }
    fadeTimer = task.delay(1 / 60, step);
  }

  function setActiveTexture(texture) {
    if (texture === activeTexture) {
      releaseTexture(texture);
      return applyShader();
    }
    stopFade();
    const previous = activeTexture;
    activeTexture = texture;
    startFade(previous);
    redraw.Fire();
  }

  function closeLive(handle) {
    handle.closed = true;
    try { handle.ws.Close(); }
    catch {
      // A close or error event may already have closed the socket.
    }
    if (handle.surface !== activeTexture && handle.surface !== fadeFromTexture) { Images.Release(handle.surface); }
  }

  function stopLive() {
    cancelTask(liveRetryTimer);
    liveRetryTimer = null;
    const handle = liveHandle;
    liveHandle = null;
    if (handle) { closeLive(handle); }
  }

  function clearActiveMedia() {
    stopLive();
    stopFade();
    const previous = activeTexture;
    activeTexture = null;
    withdrawShader();
    releaseTexture(previous);
    redraw.Fire();
  }

  function mediaCacheKey(choice) {
    if (!choice) { return ""; }
    const poster = choice.poster ? choice.poster.id + ":" + choice.poster.version : "";
    return [choice.id, choice.version, choice.kind || "img", poster, getPrefs().fit].join(":");
  }

  async function loadStillFallback(choice, seq) {
    let dataUrl = choice.image || "";
    const request = choice.poster || (!choice.kind ? choice : null);
    if (!dataUrl && request) {
      const res = await callHelper("readImage", { id: request.id, version: request.version });
      dataUrl = (res && res.dataUrl) || "";
    }
    if (!dataUrl || disposed || seq !== activeLoadSeq) { return false; }
    const texture = loadImage(dataUrl, MAX_TEXTURE_SIZE, thumbKey(choice));
    if (!texture) { return false; }
    setActiveTexture(texture);
    return true;
  }

  async function startLive(choice, seq) {
    const endpoint = await waitForHelperEndpoint(10000);
    const params = {
      key: choice.id + ":" + choice.version, kind: choice.kind || "image", fit: getPrefs().fit,
      width: windowWidth || 1280, height: windowHeight || 800,
    };
    if (choice.image) { params.dataUrl = choice.image; } else {
      params.id = choice.id;
      params.version = choice.version;
    }
    const res = await callHelper("liveStart", params, 30000);
    if (disposed || seq !== activeLoadSeq) { return; }
    if (!res || !res.url) { throw new Error("live.unavailable"); }
    const surface = Images.CreateSurface(res.width, res.height);
    if (!surface) { throw new Error("live.unavailable"); }
    let ws;
    try { ws = Ws.Connect(res.url, { headers: { Authorization: "Bearer " + endpoint.token } }); }
    catch (err) {
      Images.Release(surface);
      throw err;
    }
    const handle = { ws, surface, choiceKey: activeKey, closed: false, shown: false };
    liveHandle = handle;
    ws.Opened.Connect(() => ws.Send("next"));
    ws.Message.Connect((message) => {
      if (handle.closed || !message.binary || !message.bytes) { return; }
      Images.UpdateEncodedAsync(surface, message.bytes).then(
        (ok) => {
          if (handle.closed) { return; }
          if (ok && !handle.shown) {
            handle.shown = true;
            liveError = "";
            setActiveTexture(surface);
          }
          ws.Send("next");
        },
        () => { if (!handle.closed) { ws.Send("next"); } },
      );
    });
    function lost() {
      if (handle.closed || liveHandle !== handle || disposed) { return; }
      liveHandle = null;
      closeLive(handle);
      liveRetryTimer = task.delay(2, () => {
        liveRetryTimer = null;
        if (!disposed && activeKey === handle.choiceKey && windowVisible) {
          activeKey = "";
          syncActiveMedia();
        }
      });
    }
    ws.Closed.Connect(lost);
    ws.Error.Connect(lost);
  }

  function syncActiveMedia() {
    const choice = windowVisible ? getSelectedChoice() : null;
    const nextKey = mediaCacheKey(choice);
    if (nextKey === activeKey) { return applyShader(); }
    activeKey = nextKey;
    const seq = ++activeLoadSeq;
    stopLive();
    if (!choice) {
      if (!windowVisible && activeTexture !== null) { return; }
      return clearActiveMedia();
    }
    task.spawn(async () => {
      try {
        if (isLiveChoice(choice)) {
          try {
            await startLive(choice, seq);
            return;
          } catch (err) {
            if (disposed || seq !== activeLoadSeq) { return; }
            const message = formatError(err, "live.unavailable");
            if (liveError !== message) {
              liveError = message;
              Toast.Error(t("title"), choiceTitle(choice) + ": " + message);
            }
            await loadStillFallback(choice, seq);
            return;
          }
        }
        if (!(await loadStillFallback(choice, seq)) && !disposed && seq === activeLoadSeq) {
          throw new Error("image.readError");
        }
      } catch (err) {
        if (!disposed && seq === activeLoadSeq) { Toast.Error(t("title"), choiceTitle(choice) + ": " + formatError(err)); }
      }
    });
  }

  // --- Lazy gallery thumbnails ---
  const thumbMap = new Map();
  const thumbQueue = [];
  let activeThumbReads = 0;

  function thumbKey(choice) {
    const media = choice.poster || choice;
    return (choice.poster ? "poster:" : "") + media.id + ":" + media.version;
  }

  function pumpThumbQueue() {
    while (activeThumbReads < 2 && thumbQueue.length > 0 && !disposed) {
      const job = thumbQueue.shift();
      activeThumbReads++;
      task.spawn(async () => {
        try {
          const media = job.choice.poster || job.choice;
          const res = await callHelper("readImage", { id: media.id, version: media.version, maxSize: THUMB_TEXTURE_SIZE });
          if (disposed || thumbMap.get(job.key) !== job.entry) { return; }
          const imageId = res && res.dataUrl ? loadImage(res.dataUrl, THUMB_TEXTURE_SIZE, job.key) : null;
          thumbMap.set(job.key, imageId
            ? { status: "ready", imageId, retried: Boolean(job.entry.retried) }
            : { status: "error" });
        } catch {
          if (!disposed && thumbMap.get(job.key) === job.entry) { thumbMap.set(job.key, { status: "error" }); }
        } finally {
          activeThumbReads--;
          redraw.Fire();
          pumpThumbQueue();
        }
      });
    }
  }

  function ensureThumbnail(choice) {
    const key = thumbKey(choice);
    const existing = thumbMap.get(key);
    if (existing) {
      if (existing.imageId && !existing.retried && Images.State(existing.imageId).status === "failed") {
        releaseTexture(existing.imageId);
        thumbMap.delete(key);
      } else {
        return existing;
      }
    }
    if (choice.kind && !choice.poster && !choice.image) { return { status: "placeholder" }; }
    const retried = Boolean(existing);
    const imageId = choice.image ? loadImage(choice.image, THUMB_TEXTURE_SIZE, key) : null;
    const entry = choice.image
      ? (imageId ? { status: "ready", imageId, retried } : { status: "error" })
      : { status: "loading", retried };
    thumbMap.set(key, entry);
    if (!choice.image) {
      thumbQueue.push({ key, choice, entry });
      task.defer(pumpThumbQueue);
    }
    return entry;
  }

  function clearThumbnails() {
    thumbQueue.length = 0;
    for (const entry of thumbMap.values()) {
      if (entry.imageId) { releaseTexture(entry.imageId); }
    }
    thumbMap.clear();
  }

  function pruneThumbnails(items) {
    const valid = new Set((items || getAllWallpapers()).map(thumbKey));
    for (let i = thumbQueue.length - 1; i >= 0; i--) {
      if (!valid.has(thumbQueue[i].key)) { thumbQueue.splice(i, 1); }
    }
    for (const [key, entry] of thumbMap) {
      if (!valid.has(key)) {
        if (entry.imageId) { releaseTexture(entry.imageId); }
        thumbMap.delete(key);
      }
    }
  }

  // --- Settings actions & reactive wiring ---
  let galleryFilter = "all", galleryExpanded = false, galleryPage = 0;
  const busyActions = new Set();
  let durationInvalid = false;
  let dismissedCatalogError = "";

  const durationEditor = ctx.CreateEditor(String(getPrefs().duration));

  function validDuration(value) {
    const number = Number(String(value || "").trim());
    return Number.isInteger(number) && number >= SLIDESHOW_MIN && number <= SLIDESHOW_MAX;
  }

  function commitDuration(value) {
    durationInvalid = !validDuration(value);
    if (!durationInvalid) {
      const parsed = Number(value);
      setPref("duration", parsed);
      durationEditor.SetText(String(parsed));
    } else { redraw.Fire(); }
  }

  durationEditor.Changed.Connect((value) => {
    durationInvalid = !validDuration(value);
    redraw.Fire();
  });
  durationEditor.Submitted.Connect(commitDuration);
  durationEditor.FocusChanged.Connect((focused) => {
    if (focused) { return; }
    if (validDuration(durationEditor.Text())) { commitDuration(durationEditor.Text()); } else {
      durationInvalid = false;
      durationEditor.SetText(String(getPrefs().duration));
      redraw.Fire();
    }
  });

  async function runAction(key, action, titleKey, fallbackKey) {
    if (key && busyActions.has(key)) { return; }
    if (key) { busyActions.add(key); }
    if (key) { redraw.Fire(); }
    try {
      await action();
    } catch (err) {
      if (!disposed) { Toast.Error(t(titleKey), formatError(err, fallbackKey)); }
    } finally {
      if (key) { busyActions.delete(key); }
      if (key) { redraw.Fire(); }
    }
  }

  const chooseFolder = () => runAction("folder", async () => {
    const picked = await Workspace.PickDirectoryAsync({ title: t("folders.choose") });
    if (!picked || disposed) { return; }
    const res = await callHelper("setFolder", { folder: picked });
    if (res && typeof res.folder === "string") { folderStore.Set(res.folder); }
  }, "folders.changeError", "folders.changeError");

  const refreshCatalog = () => runAction(null, () => callHelper("refresh", {}), "folders.title", "folders.changeError");

  const addUploadedImage = () => runAction("upload", async () => {
    if (getPrefs().images.length >= MAX_UPLOADED_IMAGES) { throw new Error("image.uploadLimitError"); }
    const paths = await Workspace.PickFileAsync({
      title: t("image.choose"), multiple: false, extensions: ["png", "jpg", "jpeg", "webp", "gif", "apng"],
    });
    if (!paths || !paths.length || disposed) { return; }
    const file = await callHelper("readLocalFile", { path: paths[0] });
    if (!file || !file.dataUrl || disposed) { return; }
    const latest = getPrefs();
    const nextKey = filenameKey(file.name);
    const nextBody = imageBase64Body(file.dataUrl);
    let totalBytes = base64ByteSize(nextBody);
    for (const saved of latest.images) {
      const body = imageBase64Body(saved.image);
      totalBytes += base64ByteSize(body);
      if (saved.name && filenameKey(saved.name) === nextKey) { throw new Error("image.duplicateName"); }
      if (nextBody && nextBody === body) { throw new Error("image.duplicateImage"); }
    }
    if (latest.images.length >= MAX_UPLOADED_IMAGES || totalBytes > MAX_TOTAL_UPLOADED_BYTES) { throw new Error("image.uploadLimitError"); }
    for (const item of getAllWallpapers()) {
      const name = fileNameFromId(item.id);
      if (name && filenameKey(name) === nextKey) { throw new Error("image.duplicateName"); }
    }
    const id = "upload:" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
    updatePrefs((draft) => {
      draft.images = draft.images.concat([{ id, name: file.name, image: file.dataUrl, animated: Boolean(file.animated) }]);
      draft.enabled = true;
      draft.preset = id;
    });
  }, "title");

  function removeUploadedWallpaper(choice) {
    if (!isUploadId(choice.id)) { return; }
    const all = getAllWallpapers();
    updatePrefs((draft) => {
      draft.images = draft.images.filter((item) => item.id !== choice.id);
      if (draft.preset === choice.id) {
        const idx = all.findIndex((item) => item.id === choice.id);
        const next = all[idx + 1] || all.find((item) => item.id !== choice.id);
        draft.preset = next ? next.id : "";
        if (!next) { draft.enabled = false; }
      }
    });
  }

  function refreshWindow() {
    pruneThumbnails();
    syncActiveMedia();
    scheduleSlideshow();
    redraw.Fire();
  }

  prefsStore.Changed.Connect(() => {
    const duration = String(getPrefs().duration);
    if (!durationEditor.Focused() && durationEditor.Text() !== duration) {
      durationEditor.SetText(duration);
      durationInvalid = false;
    }
    refreshWindow();
  });

  let previewApplied = false;
  function maybeApplyCliPreview() {
    if (previewApplied) { return; }
    const query = App.Arg("wallpaper-preview");
    if (!query) {
      previewApplied = true;
      return;
    }
    const list = getAllWallpapers();
    if (!list.length) { return; }
    const match = list.find((item) => choiceTitle(item).toLowerCase().includes(query.toLowerCase())) || list[0];
    previewApplied = true;
    const rawTint = App.Arg("wallpaper-preview-tint");
    const tint = rawTint ? Number(rawTint) : NaN;
    updatePrefs((draft) => {
      draft.enabled = true;
      draft.preset = match.id;
      if (Number.isFinite(tint) && tint >= 0 && tint <= 100) { draft.tint = Math.round(tint); }
    });
    if (App.Arg("wallpaper-preview-picker") === "1") {
      task.defer(() => Dialog.Open("picker"));
    } else if (App.Arg("wallpaper-preview-settings") === "1") {
      task.defer(() => Layout.OpenSettings("wallpaper"));
    }
  }

  catalogStore.Changed.Connect(() => {
    if (!(catalogStore.Get() || {}).error) { dismissedCatalogError = ""; }
    maybeApplyCliPreview();
    refreshWindow();
  });

  ctx.Disposing.Connect(() => {
    disposed = true;
    clearSlideTimer();
    clearActiveMedia();
    if (uniformsId) { Shaders.ReleaseUniforms(uniformsId); }
    if (sidebarShaderId) { Shaders.Release(sidebarShaderId); }
    if (shaderId) { Shaders.Release(shaderId); }
    clearThumbnails();
  });

  syncActiveMedia();
  scheduleSlideshow();

  // Theme.Resolve only works during a render; this empty overlay tracks theme tokens and window size.
  ctx.AddSlot({
    id: "size",
    at: "window.overlay",
    order: -100,
    render: (_view, props) => {
      themeSignal.Version();
      let shaderDirty = false;
      const base = parseHexColor(Theme.Resolve("bg-base"));
      if (base) {
        const bgWeak = parseHexColor(Theme.Resolve("bg-weak")) || base;
        const surface1 = parseHexColor(Theme.Resolve("surface-1")) || base;
        const dark = base[0] + base[1] + base[2] < 1.5;
        const textStrong = parseHexColor(Theme.Resolve("text-strong")) || (dark ? [0.98, 0.98, 0.98] : [0.08, 0.08, 0.08]);
        // Exact bg-base cutoff keeps near-bg pixels (#161617/#171717 in photos, hover rows, and cards) opaque.
        const next = base.concat([0.0005, 0.0025], surface1, textStrong);
        if (!themeBackground || themeBackground.join(",") !== next.join(",") || themeBgWeak.join(",") !== bgWeak.join(",")) {
          themeBackground = next;
          themeBgWeak = bgWeak;
          shaderDirty = true;
        }
      }
      const nextSideKey = sidePanelState().join(",");
      if (nextSideKey !== sideClipKey) {
        sideClipKey = nextSideKey;
        shaderDirty = true;
      }
      if (shaderDirty) { task.defer(applyShader); }
      if (props && props.width > 0 && props.height > 0) {
        windowWidth = props.width;
        windowHeight = props.height;
      }
      return null;
    },
  });

  Theme.Changed.Connect(() => themeSignal.Fire());
  App.RouteChanged.Connect(() => {
    if (routeKind() !== "settings") { clearThumbnails(); }
    applyShader();
  });
  App.VisibilityChanged.Connect((visible) => {
    windowVisible = Boolean(visible);
    scheduleSlideshow();
    syncActiveMedia();
  });

  // --- UI helpers ---
  const mediaLabel = (item) => ({ video: "Video", html: "HTML" })[item.kind] || "Live";
  const row = (children, props) => ui.row(Object.assign({ align: "center", gap: 8 }, props), children);
  const centered = (child, props) => ui.box(Object.assign({ w: "full", h: "full", center: true }, props), [child]);
  const button = (key, text, onPress, props) => ui.button(Object.assign({ key, text, onPress }, props));
  const iconButton = (key, icon, label, onPress, props) =>
    ui.iconButton(Object.assign({ key, icon, label, onPress, size: "small" }, props));
  const track = (...signals) => signals.forEach((signal) => signal.Version());
  const choiceText = (item, selected, size, weight) => ui.text(choiceTitle(item), {
    size, weight: selected ? "semibold" : weight, color: selected ? "text-strong" : "text-base", truncate: true, grow: 1,
  });

  function tileCard(key, label, onPress, children, props) {
    return ui.col(Object.assign({
      key, role: "button", label, radius: 8, clip: 8, fill: "surface-2", hover: "surface-hover",
      press: "surface-press", border: "border-base", borderWidth: 1, cursor: "pointer", onPress,
    }, props), children);
  }

  function switchControl(key, checked, onChange, props) {
    return ui.switch(Object.assign({ key: "sw-" + key, label: t(key + ".title"), checked,
      onChange: (ev) => onChange(Boolean(ev.checked)),
    }, props));
  }

  function renderSlider(key, value, min, max, step, onChange, unit) {
    const pct = clamp((value - min) / (max - min), 0, 1);
    const stepButton = (dir) => button(key + (dir < 0 ? "-dec" : "-inc"), dir < 0 ? "−" : "+",
      () => onChange(clamp(value + dir * step, min, max)), {
        label: dir < 0 ? "Decrease" : "Increase", variant: "ghost", size: "small",
        disabled: dir < 0 ? value <= min : value >= max,
      });
    return row([
      stepButton(-1),
      ui.box({
        key: key + "-track", w: SLIDER_TRACK_W, h: 24, cursor: "pointer",
        onDrag: (ev) => {
          if (typeof ev.fx === "number" && Number.isFinite(ev.fx)) {
            const next = clamp(Math.round(min + ev.fx * (max - min)), min, max);
            if (next !== value) { onChange(next); }
          }
        },
      }, [
        ui.box({ key: key + "-rail", pin: { top: 10, left: 0, right: 0 }, h: 4, radius: 2, fill: "surface-3" }),
        ui.box({ key: key + "-fill", pin: { top: 10, left: 0 },
          w: Math.max(4, Math.round(pct * SLIDER_TRACK_W)), h: 4, radius: 2, fill: "accent",
        }),
        ui.box({ key: key + "-thumb",
          pin: { top: 5, left: Math.round(pct * (SLIDER_TRACK_W - SLIDER_THUMB_W)) },
          w: SLIDER_THUMB_W, h: SLIDER_THUMB_W, radius: SLIDER_THUMB_W / 2,
          fill: "text-strong", border: "border-base", shadow: "raised",
        }),
      ]),
      stepButton(1),
      ui.text(String(value) + (unit || "%"), {
        key: key + "-val", w: 44, size: 13, color: "text-weak", tabular: true, textAlign: "end",
      }),
    ], { key: key + "-ctrl" });
  }

  function settingsRow(key, control, description) {
    return ui.settingsRow({
      id: "wallpaper-" + key, title: t(key + ".title"),
      description: description === undefined ? t(key + ".description") : description,
    }, control);
  }

  function selectControl(key, value, values, onChange, labelKey) {
    return ui.select({
      key: "sel-" + (key === "gallery" ? "filter" : key), label: t(labelKey || key + ".title"), value,
      options: values.map((option) => ({ value: option, label: t(key + "." + option) })),
      onChange: (ev) => { if (values.includes(ev.value)) { onChange(ev.value); } },
    });
  }

  function galleryTile(item, selectedId) {
    const selected = selectedId === item.id;
    const live = isLiveChoice(item);
    const thumb = ensureThumbnail(item);
    const state = thumb.imageId ? Images.State(thumb.imageId) : null;
    let content;
    if (thumb.imageId && state && state.status === "loaded") {
      content = ui.image({ key: "thumb-img-" + item.id, image: thumb.imageId, w: "full", h: "full", fit: "cover" });
    } else if (thumb.status === "loading" || (state && state.status === "loading")) {
      content = centered(ui.loader({ size: 16 }));
    } else if (item.kind === "video" || item.kind === "html") {
      content = ui.col({ w: "full", h: "full", center: true, gap: 4 }, [
        ui.icon("live", { size: 22, color: "icon-weak" }),
        ui.text(mediaLabel(item), { size: 11, color: "text-weaker" }),
      ]);
    } else {
      content = centered(ui.icon("wallpaper", { size: 20, color: "icon-weaker" }));
    }
    const children = [content];
    if (live) {
      children.push(ui.box({
        key: "live-tag-" + item.id, pin: { top: 6, left: 6 }, px: 6, py: 2, radius: 4, fill: "#00000099",
      }, [ui.text(mediaLabel(item).toUpperCase(), { size: 10, weight: "semibold", color: "#ffffff" })]));
    }
    if (isUploadId(item.id)) {
      children.push(ui.box({ key: "rm-wrap-" + item.id, pin: { top: 4, right: 4 } }, [
        iconButton("rm-btn-" + item.id, "close", t("image.remove") + ": " + choiceTitle(item),
          () => removeUploadedWallpaper(item), { variant: "neutral" }),
      ]));
    }
    return tileCard("tile-" + item.id, choiceTitle(item), () => selectWallpaper(item.id), [
      ui.box({ w: "full", aspect: 1.6, fill: "surface-3", clip: true }, children),
      row([
        choiceText(item, selected, 12, "medium"),
        live ? ui.icon("live", { size: 12, color: "icon-weak" }) : null,
      ], { w: "full", px: 8, py: 6, gap: 6 }),
    ], { fill: selected ? "surface-selected" : "surface-2",
      border: selected ? "accent" : "border-weak", borderWidth: selected ? 2 : 1 });
  }

  function uploadTile() {
    const uploadBusy = busyActions.has("upload");
    const label = t(uploadBusy ? "image.loading" : "image.choose");
    return tileCard("tile-add-image", label, () => { void addUploadedImage(); }, [
      ui.box({ w: "full", aspect: 1.6, center: true }, [
        uploadBusy ? ui.loader({ size: 18 }) : ui.text("+", { size: 28, weight: "regular", color: "text-weak" }),
      ]),
      ui.row({ w: "full", px: 8, py: 6, center: true }, [
        ui.text(label, { size: 12, color: "text-weak", truncate: true }),
      ]),
    ], { disabled: uploadBusy });
  }

  function setGalleryFilter(value) {
    galleryFilter = value;
    galleryExpanded = false;
    galleryPage = 0;
    redraw.Fire();
  }

  function galleryError(error) {
    if (!error || error === dismissedCatalogError) { return null; }
    return row([
      ui.text(formatCatalogError(error), { size: 12, color: "text-base", wrap: true, grow: 1 }),
      iconButton("btn-dismiss-error", "close", "Dismiss", () => {
        dismissedCatalogError = error;
        redraw.Fire();
      }, { variant: "ghost" }),
    ], { key: "sec-gallery-error", w: "full", px: 10, py: 8, radius: 6, fill: "status-warning-bg",
      align: "start", justify: "between" });
  }

  function galleryFooter(filteredCount, pageCount) {
    if (!galleryExpanded && filteredCount <= COLLAPSED_TILE_LIMIT) { return null; }
    const controls = [];
    if (galleryExpanded && pageCount > 1) {
      controls.push(
        button("btn-page-prev", "←", () => { galleryPage--; redraw.Fire(); },
          { variant: "ghost", size: "small", disabled: galleryPage <= 0 }),
        ui.text((galleryPage + 1) + " / " + pageCount, { size: 12, color: "text-weak", tabular: true }),
        button("btn-page-next", "→", () => { galleryPage++; redraw.Fire(); },
          { variant: "ghost", size: "small", disabled: galleryPage >= pageCount - 1 }),
      );
    }
    controls.push(button("btn-toggle-expand", t(galleryExpanded ? "gallery.showLess" : "gallery.showMore"), () => {
      galleryExpanded = !galleryExpanded;
      galleryPage = 0;
      redraw.Fire();
    }, { variant: "ghost", size: "small" }));
    return ui.row({ w: "full", align: "center", justify: "center", gap: 8, pt: 4 }, controls);
  }

  function renderGallery(prefs, cat, all) {
    const selected = getSelectedChoice();
    const filtered = galleryFilter === "all" ? all : all.filter((item) => isLiveChoice(item) === (galleryFilter === "live"));
    const pageCount = Math.max(1, Math.ceil(filtered.length / EXPANDED_PAGE_LIMIT));
    galleryPage = clamp(galleryPage, 0, pageCount - 1);
    const start = galleryPage * EXPANDED_PAGE_LIMIT;
    const visible = galleryExpanded ? filtered.slice(start, start + EXPANDED_PAGE_LIMIT) : filtered.slice(0, COLLAPSED_TILE_LIMIT);
    // Release off-page thumbnail handles before allocating new ones so host image caches never evict visible tiles.
    pruneThumbnails(visible);
    const tiles = visible.map((item) => galleryTile(item, selected ? selected.id : prefs.preset)).concat([uploadTile()]);
    return ui.col({ key: "sec-gallery", w: "full", fill: "surface-1", border: "border-weak", radius: 10, pad: 16, gap: 12 }, [
      row([
        ui.text(t("preset.title"), { size: 14, weight: "medium", color: "text-strong" }),
        row([
          selectControl("gallery", galleryFilter, ["all", "static", "live"], setGalleryFilter, "gallery.filter"),
          selectControl("fit", prefs.fit, ["cover", "contain"], (value) => setPref("fit", value)),
        ]),
      ], { w: "full", justify: "between", gap: 12 }),
      galleryError(cat.error),
      ui.box({ key: "gallery-grid", w: "full", cols: 3, gap: 10 }, tiles),
      !filtered.length ? ui.text(t("gallery.empty"), { size: 12, color: "text-weak" }) : null,
      galleryFooter(filtered.length, pageCount),
    ]);
  }

  function slideshowRows(prefs) {
    const rows = [settingsRow("slideshow", switchControl("slideshow", prefs.slideshow, (value) => setPref("slideshow", value)))];
    if (prefs.slideshow) {
      rows.push(
        settingsRow("transition", selectControl("transition", prefs.transition, ["none", "fade"], (value) => setPref("transition", value))),
        settingsRow("duration", row([
          ui.field({ key: "fld-duration", w: 88, editor: durationEditor, invalid: durationInvalid, label: t("duration.title") }),
          ui.text("s", { size: 13, color: "text-weak" }),
        ], { gap: 6 })),
      );
    }
    return rows;
  }

  // --- Settings > Wallpapers ---
  ctx.AddSettingsPage({
    id: "wallpaper", title: t("title"), description: t("description"), icon: "wallpaper",
    entries: Object.entries({
      enabled: "backdrop background", folders: "folder local directory", preset: "gallery image upload fit",
      slideshow: "slideshow cycle duration fade", tint: "tint opacity contrast",
      brightness: "brightness dark light", blur: "blur soft frost glass",
    }).map(([key, keywords]) => ({ id: "wallpaper-" + key, title: t(key + ".title"), keywords: "wallpaper " + keywords })),
    render: () => {
      track(redraw, prefsStore, catalogStore, durationEditor);
      const prefs = getPrefs();
      const cat = catalogStore.Get() || {};
      const all = getAllWallpapers();
      const folder = cat.folderLabel || cat.folder || "";
      const folderBusy = busyActions.has("folder");
      return ui.col({ key: "wallpaper-settings-root", w: "full", gap: 16 }, [
        ui.settingsList({ key: "sec-general" }, [
          settingsRow("enabled", switchControl("enabled", prefs.enabled, setEnabled, { disabled: !prefs.enabled && !all.length }), ""),
          settingsRow("folders", row([
            folder ? button("btn-refresh-folder", "Refresh", () => { void refreshCatalog(); }, { variant: "ghost", size: "small" }) : null,
            button("btn-choose-folder", t("folders.choose"), () => { void chooseFolder(); }, { loading: folderBusy, disabled: folderBusy }),
          ]), t("folders.description") + (folder ? "\n" + folder : "")),
        ]),
        renderGallery(prefs, cat, all),
        ui.settingsList({ key: "sec-slideshow", title: "Slideshow" }, slideshowRows(prefs)),
        ui.settingsList({ key: "sec-appearance", title: "Appearance" }, [
          ["tint", 0, 100, 5], ["brightness", 25, 150, 5], ["blur", 0, 20, 1, "px"],
        ].map(([key, min, max, step, unit]) =>
          settingsRow(key, renderSlider(key, prefs[key], min, max, step, (value) => setPref(key, value), unit)))),
      ]);
    },
  });

  // --- Picker Dialog & Commands (/wallpaper) ---
  const searchEditor = ctx.CreateEditor("");
  let pickerActiveIdx = 0;

  const getFilteredPickerRows = () =>
    getAllWallpapers().filter((item) => matchesSubsequence(choiceTitle(item), searchEditor.Text()));

  searchEditor.Changed.Connect(() => {
    pickerActiveIdx = 0;
    redraw.Fire();
  });
  searchEditor.Submitted.Connect(() => {
    const rows = getFilteredPickerRows();
    const picked = rows[pickerActiveIdx] || rows[0];
    if (picked) { selectWallpaper(picked.id); }
  });
  searchEditor.KeyPressed.Connect((key) => {
    if (key === "Escape") { return void Dialog.Close(); }
    const rows = getFilteredPickerRows();
    if (!rows.length) { return; }
    if (key === "ArrowDown" || key === "ArrowUp") {
      pickerActiveIdx = (pickerActiveIdx + (key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
      redraw.Fire();
    }
  });

  ctx.AddDialog({
    id: "picker", title: t("picker.title"), size: "tall",
    render: () => {
      track(redraw, prefsStore, catalogStore, searchEditor);

      const prefs = getPrefs();
      const all = getAllWallpapers();
      const rows = getFilteredPickerRows();
      const selected = getSelectedChoice();
      if (pickerActiveIdx >= rows.length) { pickerActiveIdx = 0; }

      const options = rows.length
        ? rows.map((item, index) => {
            const current = Boolean(selected && item.id === selected.id);
            return ui.option({
              key: "pick-opt-" + item.id, selected: index === pickerActiveIdx, label: choiceTitle(item),
              w: "full", px: 10, py: 7, radius: 6, hover: "surface-hover", cursor: "pointer",
              onHover: (ev) => {
                if (ev.entered && pickerActiveIdx !== index) {
                  pickerActiveIdx = index;
                  redraw.Fire();
                }
              },
              onPress: () => selectWallpaper(item.id),
            }, [
              row([
                choiceText(item, current, 13, "regular"),
                isLiveChoice(item) ? ui.badge({ text: mediaLabel(item) }) : null,
                current ? ui.icon("check", { size: 14, color: "accent" }) : null,
              ], { w: "full" }),
            ]);
          })
        : [ui.box({ w: "full", py: 24, center: true }, [ui.text(t("picker.empty"), { size: 13, color: "text-weak" })])];

      return ui.col({ key: "picker-root", w: "full", gap: 10 }, [
        ui.dialogHeader({ title: t("picker.title"), description: t("picker.description") }),
        ui.box({ w: "full", px: 16 }, [
          ui.field({
            key: "picker-search", w: "full", editor: searchEditor, placeholder: t("picker.search"),
            icon: "magnifying-glass", clearable: searchEditor.Text().length > 0,
            keys: ["ArrowUp", "ArrowDown", "Escape"],
          }),
        ]),
        ui.listbox({ key: "picker-list", w: "full", shrink: true, minH: 0, maxH: 320, scrollY: true, px: 12, py: 4, gap: 2 }, options),
        ui.divider(),
        row([
          button("picker-toggle", t(prefs.enabled ? "picker.disable" : "picker.enable"), () => setEnabled(!prefs.enabled),
            { variant: "neutral", disabled: !prefs.enabled && !all.length }),
          button("picker-open-settings", t("picker.settings"), () => {
            Dialog.Close();
            Layout.OpenSettings("wallpaper");
          }, { variant: "ghost" }),
        ], { w: "full", px: 16, pt: 2, pb: 14, justify: "between" }),
      ]);
    },
  });

  ctx.AddCommand({
    id: "settings", title: t("title"), description: t("description"),
    keywords: "wallpaper background image backdrop",
    run: () => Layout.OpenSettings("wallpaper"),
  });

  ctx.AddCommand({
    id: "choose", title: t("picker.title"), description: t("picker.description"),
    keywords: "wallpaper background image backdrop",
    slash: { name: "wallpaper" },
    run: async (input) => {
      const arg = String(input || "").trim();
      const lower = arg.toLowerCase();
      if (["off", "disable", "none"].includes(lower)) { return setEnabled(false); }
      if (["on", "enable"].includes(lower)) { return setEnabled(true); }
      if (lower === "settings") { return void Layout.OpenSettings("wallpaper"); }
      await refreshCatalog();
      if (disposed) { return; }
      const exact = arg && getAllWallpapers().find((item) => choiceTitle(item).toLowerCase() === lower);
      if (exact) { return selectWallpaper(exact.id); }
      searchEditor.SetText(arg);
      pickerActiveIdx = 0;
      Dialog.Open("picker");
      task.defer(() => searchEditor.Focus());
    },
  });
});
