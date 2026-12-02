// Roda o Arasaka Audio fora da Central, no navegador, para desenvolver a tela e o motor:
//   npm run dev            -> http://127.0.0.1:5177
// O motor (module/backend.js) roda aqui mesmo com um ctx de mentira; a tela recebe um window.piphin que fala por HTTP.
// O kit visual (piphin://ui/) vem da pasta web/ui do repositório da Central: CENTRAL=<pasta>, ../ArasakaCentral ou ../repo.
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

const ROOT = path.join(__dirname, "..");
const PORT = +process.env.PORT || 5178;
const UI = [process.env.CENTRAL, path.join(ROOT, "..", "ArasakaCentral"), path.join(ROOT, "..", "repo")]
  .filter(Boolean).map((d) => path.join(d, "web", "ui")).find((d) => fs.existsSync(path.join(d, "kit.css")));
if (!UI) console.warn("Aviso: kit da Central não encontrado (defina CENTRAL=<pasta do ArasakaCentral>); a tela fica sem estilo.");

const dataDir = path.join(os.tmpdir(), "arasaka-audio-dev");
fs.mkdirSync(dataDir, { recursive: true });
const handlers = new Map();
const clients = new Set();
const emit = (ch, data) => { const m = `data: ${JSON.stringify({ ch, data })}\n\n`; for (const c of clients) c.write(m); };
const ctx = {
  id: "audio", version: "dev", dir: path.join(ROOT, "module"), dataDir, lang: "pt", t: (s) => s,
  handle: (ch, fn) => handlers.set(ch, fn), emit, onStop: () => {}, log: (...a) => console.log("[log]", ...a),
  host: {
    showItem: async (p) => { console.log("[mostrar]", p); return true; },
    notify: async (t, b) => { console.log("[notificação]", t, "-", b); return true; },
    keepAlive: async (on, why) => { console.log("[keepAlive]", on, why); return true; },
    registerHotkey: async (acc) => { console.log("[atalho]", acc); return true; },
    unregisterHotkey: async () => true,
    on: () => {},
  },
};
require(path.join(ROOT, "module", "backend.js")).activate(ctx);

const BRIDGE = `window.piphin = {
  info: { id: "audio", name: "Arasaka Audio", version: "dev", hubVersion: "dev", lang: "pt" },
  invoke: (ch, ...args) => fetch("/__invoke", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ch, args }) }).then((r) => r.json()),
  _l: {}, on(ch, fn) { (this._l[ch] = this._l[ch] || []).push(fn); },
};
new EventSource("/__events").onmessage = (e) => { const m = JSON.parse(e.data); (piphin._l[m.ch] || []).forEach((f) => f(m.data)); };`;
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".png": "image/png", ".svg": "image/svg+xml" };

http.createServer(async (req, res) => {
  const url = decodeURIComponent(req.url.split("?")[0]);
  if (url === "/__invoke" && req.method === "POST") {
    let body = ""; for await (const c of req) body += c;
    const { ch, args } = JSON.parse(body);
    const fn = handlers.get(ch);
    let out;
    try { if (!fn) throw new Error(`O módulo não responde a "${ch}"`); out = { ok: true, data: await fn(...(args || [])) }; }
    catch (e) { out = { ok: false, error: e.message }; }
    res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify(out));
  }
  if (url === "/__events") { res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" }); clients.add(res); req.on("close", () => clients.delete(res)); return; }
  if (url === "/__bridge.js") { res.writeHead(200, { "content-type": "text/javascript" }); return res.end(BRIDGE); }
  let file;
  if (url.startsWith("/__ui/") && UI) file = path.join(UI, url.slice(6));
  else if (url.startsWith("/icons/")) file = path.join(ROOT, url);
  else file = path.join(ROOT, "web", url === "/" ? "index.html" : url);
  if (!path.resolve(file).startsWith(path.resolve(ROOT)) && !(UI && path.resolve(file).startsWith(path.resolve(UI)))) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end("404"); }
    if (file.endsWith("index.html")) buf = Buffer.from(String(buf).replace(/piphin:\/\/ui\//g, "/__ui/").replace(/<script /, '<script src="/__bridge.js"></script><script '));
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" }); res.end(buf);
  });
}).listen(PORT, "127.0.0.1", () => console.log(`Arasaka Audio (dev): http://127.0.0.1:${PORT}  · dados em ${dataDir}`));
