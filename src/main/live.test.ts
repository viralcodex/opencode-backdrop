import { expect, test } from "bun:test"
import { createRequire } from "node:module"
import { Script, createContext } from "node:vm"
import ts from "typescript"

async function runHarness(harness: string): Promise<unknown> {
  const source = await Bun.file(new URL("live.ts", import.meta.url)).text()
  const compiled = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true,
  } }).outputText
  const nodeRequire = createRequire(import.meta.url)
  const context = createContext({
    require: (id: string): unknown => {
      if (id === "../src/shared/wallpaper-error") {
        return { WallpaperError: class extends Error {} }
      }
      return nodeRequire(id) as unknown
    },
    module: { exports: {} }, exports: {}, Buffer, process, setTimeout, clearTimeout,
  })
  new Script(`${compiled}\n
    const calls = [];
    const renderer = new Renderer({ pageUrl: (id) => id });
    renderer.send = async (method, params) => {
      calls.push({ method, params });
      return {};
    };
    const fixture = { id: "test", cdpSessionId: "cdp", targetId: "target", frame: Buffer.from("jpeg"),
      frameSeq: 1, lastAckAt: 0, pendingAck: 17, loaded: Promise.resolve(),
      width: 1600, height: 1000, screencasting: false };
  `).runInContext(context)
  const result: unknown = new Script(harness).runInContext(context)
  return result
}

test("live delivery acknowledges immediately and rejects oversized/unmasked WebSocket frames", async () => {
  const result = await runHarness(`(() => {
    const { Duplex } = require("node:stream");
    class Socket extends Duplex {
      frames = [];
      _read() {}
      _write(frame, encoding, done) {
        this.frames.push(frame);
        done();
      }
    }
    const session = { ...fixture, clients: new Set() };
    renderer.sessions.set(session.id, session);
    const socket = new Socket();
    const client = { socket, wantsFrame: true, sentSeq: 0 };
    session.clients.add(client);
    renderer.deliver(session, client);
    const ack = calls[0];
    const oversized = new Socket();
    renderer.listenClient(session, { socket: oversized, wantsFrame: false, sentSeq: 0 });
    oversized.emit("data", Buffer.from([0x81, 0xfe, 0x7f, 0xff]));
    const unmasked = new Socket();
    renderer.listenClient(session, { socket: unmasked, wantsFrame: false, sentSeq: 0 });
    unmasked.emit("data", Buffer.from([0x81, 0x04]));
    renderer.dispose();
    return { ack, delivered: socket.frames.length, wantsFrame: client.wantsFrame,
      oversizedClosed: oversized.destroyed, unmaskedClosed: unmasked.destroyed,
      clientClosed: socket.destroyed, sessions: renderer.sessions.size, idleTimer: !!renderer.browserIdleTimer };
  })()`)
  expect(result).toEqual({
    ack: { method: "Page.screencastFrameAck", params: { sessionId: 17 } },
    delivered: 1, wantsFrame: false, oversizedClosed: true, unmaskedClosed: true,
    clientClosed: true, sessions: 0, idleTimer: false,
  })
})

test("failed live initialization closes its target and removes its wrapper page", async () => {
  const result = await runHarness(`(async () => {
    renderer.ensureBrowser = async () => ({});
    renderer.send = async (method) => {
      calls.push(method);
      if (method === "Target.createTarget") return { targetId: "target" };
      if (method === "Target.attachToTarget") throw new Error("attach failed");
      return {};
    };
    let rejected = false;
    try {
      await renderer.start({ key: "key", width: 1280, height: 800,
        source: { kind: "image", dataUrl: "data:image/png;base64,test", fit: "cover" } });
    } catch { rejected = true; }
    const pages = renderer.pages.size;
    renderer.dispose();
    return { rejected, pages, sessions: renderer.sessions.size, calls };
  })()`)
  expect(result).toEqual({ rejected: true, pages: 0, sessions: 0,
    calls: ["Target.createTarget", "Target.attachToTarget", "Target.closeTarget"] })
})

test("screencast uses scaled dimensions without installing an animation throttle", async () => {
  const result = await runHarness(`(async () => {
    const session = { ...fixture, clients: new Set() };
    renderer.sessions.set(session.id, session);
    await renderer.setScreencast(session, true);
    renderer.dispose();
    return calls;
  })()`)
  expect(result).toEqual([{ method: "Page.startScreencast", params: {
    format: "jpeg", quality: 75, maxWidth: 1280, maxHeight: 800, everyNthFrame: 1,
  } }])
  const source = await Bun.file(new URL("live.ts", import.meta.url)).text()
  expect(source).toContain("const MIN_FRAME_INTERVAL_MS = 16")
  expect(source).not.toContain("RAF_THROTTLE_SCRIPT")
})

test("browser request interception blocks external navigation and unsigned local resources", async () => {
  const result = await runHarness(`(() => {
    renderer.sessions.set("test", { cdpSessionId: "cdp", allowedUrls: new Set(["http://127.0.0.1:123/token"]) });
    for (const url of ["http://127.0.0.1:123/token#fragment", "https://example.com/", "http://127.0.0.1:123/rpc"]) {
      renderer.interceptRequest("cdp", { requestId: url, request: { url } });
    }
    return calls.map((call) => call.method);
  })()`)
  expect(result).toEqual(["Fetch.continueRequest", "Fetch.failRequest", "Fetch.failRequest"])
})

test("a browser spawn error rejects startup without crashing the helper", async () => {
  const result = await runHarness(`(async () => {
    const saved = process.env.OPENCODE_WALLPAPER_BROWSER;
    process.env.OPENCODE_WALLPAPER_BROWSER = process.cwd();
    const renderer = new Renderer({ pageUrl: (id) => id });
    try {
      await renderer.start({ key: "bad-browser", width: 1280, height: 800,
        source: { kind: "image", dataUrl: "data:image/png;base64,test", fit: "cover" } });
      return false;
    } catch { return true; }
    finally {
      renderer.dispose();
      if (saved === undefined) delete process.env.OPENCODE_WALLPAPER_BROWSER;
      else process.env.OPENCODE_WALLPAPER_BROWSER = saved;
    }
  })()`)
  expect(result).toBe(true)
})
