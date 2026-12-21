const plugin = require("@opencode/plugin");
// Injected by script/build.ts.
const HELPER_BASE64 = __WALLPAPER_HELPER_BASE64__;
function initialConfiguredFolder(options) {
  if (!options || typeof options !== "object") { return ""; }
  const value = options.folder !== undefined ? options.folder : options.folders;
  if (typeof value === "string") { return value.trim(); }
  return Array.isArray(value) && typeof value[0] === "string" ? value[0].trim() : "";
}

async function resolveJsRuntime(Process, platform) {
  if (platform !== "windows") {
    const probe = await Process.RunAsync({ program: "/bin/sh", args: ["-lc", "command -v bun || command -v node"], timeout: 5 });
    const candidate = (probe.stdout || "").trim().split("\n")[0].trim();
    if (probe.ok && candidate) { return candidate; }
  }
  const candidates = platform === "windows" ? ["bun.exe", "node.exe", "bun", "node"]
    : ["/opt/homebrew/bin/bun", "/opt/homebrew/bin/node", "/usr/local/bin/bun", "/usr/local/bin/node", "bun", "node"];
  for (const program of candidates) {
    if ((await Process.RunAsync({ program, args: ["--version"], timeout: 4 })).ok) { return program; }
  }
  return null;
}

module.exports = plugin.defineApp(function (ctx) {
  const { Process, Store, App, Console } = ctx.services;
  const folderStore = Store.Value("folder", "");
  const catalogStore = Store.Memory("catalog", {
    folder: "", folderLabel: "", ready: false, images: [], error: "", folderError: "",
    helperReady: false, helperError: "", apiPort: 0, apiToken: "",
  });
  let disposed = false;
  let helperProc = null;
  let stdoutBuffer = "";
  const publishCatalog = (patch) => catalogStore.Set(Object.assign({}, catalogStore.Get() || {}, patch));
  const unavailable = () => publishCatalog({ ready: true, helperReady: false, helperError: "folders.unavailable" });
  function handleHelperLine(line) {
    let msg;
    try { msg = JSON.parse(line.trim()); }
    catch { return; }
    if (msg.event === "ready") {
      publishCatalog({ helperReady: true, helperError: "", apiPort: msg.apiPort || 0, apiToken: msg.apiToken || "" });
    } else if (msg.event === "state" && msg.state) {
      publishCatalog(Object.assign({}, msg.state, { helperReady: true, helperError: "" }));
    } else if (msg.event === "fatal") {
      const error = msg.error || "folders.unavailable";
      Console.Error("Wallpaper helper fatal error:", error);
      publishCatalog({ ready: true, helperReady: false, helperError: error, error });
    }
  }

  ctx.Disposing.Connect(() => {
    disposed = true;
    if (helperProc && helperProc.Running()) { helperProc.Kill(); }
  });
  task.spawn(async () => {
    if (!HELPER_BASE64) { return unavailable(); }
    const runtime = await resolveJsRuntime(Process, App.Platform);
    if (disposed) { return; }
    if (!runtime) {
      Console.Error("Wallpaper helper requires Node.js or Bun on PATH.");
      return unavailable();
    }
    const helperPath = App.TempDir() + (App.Platform === "windows" ? "\\" : "/") + "wallpaper-helper.mjs";
    const prepared = await Process.RunAsync({ program: runtime, args: ["-e",
      "const fs = require('node:fs'); fs.writeFileSync(process.argv[1], Buffer.from(fs.readFileSync(0, 'utf8'), 'base64'));",
      helperPath], stdin: HELPER_BASE64, timeout: 10,
    });
    if (disposed) { return; }
    if (!prepared.ok) {
      Console.Error("Failed to prepare wallpaper helper:", prepared.stderr || prepared.error);
      return unavailable();
    }
    const initialFolder = folderStore.Get() || initialConfiguredFolder(App.PluginOptions()) || (App.Arg("wallpaper-folder") || "").trim();
    helperProc = Process.Spawn({ program: runtime, args: [helperPath, initialFolder], keepStdin: true });
    helperProc.Output.Connect((stream, chunk) => {
      if (disposed) { return; }
      if (stream === "stderr") {
        if (chunk.trim()) { Console.Warn("wallpaper-helper:", chunk.trim()); }
        return;
      }
      stdoutBuffer += chunk;
      const lines = stdoutBuffer.split("\n");
      stdoutBuffer = lines.pop();
      lines.forEach(handleHelperLine);
    });
    helperProc.Exited.Connect((exit) => {
      if (disposed || exit.killed) { return; }
      Console.Error("Wallpaper helper exited unexpectedly:", JSON.stringify(exit));
      publishCatalog({
        ready: true, helperReady: false, helperError: exit.error || "folders.unavailable", apiPort: 0, apiToken: "",
      });
    });
  });
});
