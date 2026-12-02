// Teste real (Windows), do começo ao fim: o motor do módulo (backend.js) com o som de verdade.
// Toca um tom numa saída (padrão: "Saída Digital", que costuma não ter nada ligado) com um trecho baixo, um trecho que
// estoura e outro baixo. Só o app do teste (powershell) tem regra; todo o resto fica "sem limite", então nenhum outro
// app é mexido. Mostra o volume do app do teste ao longo do tempo, o histórico e o aviso.
// Uso: node test/real/e2e.js ["Nome da saída"]
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const DEV = process.argv[2] || "Saída Digital";
const ROOT = path.join(__dirname, "..", "..");
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "arasaka-audio-e2e-"));
// limite 70 (= -18 dBFS), folga 3 dB, reação rápida, só para o app do teste
fs.writeFileSync(path.join(dataDir, "config.json"), JSON.stringify({
  cfg: { enabled: true, apps: { "*": { mode: "off" }, powershell: { mode: "limit", limit: 70, tol: 3, speed: "rapida" } }, outputs: {}, maxCut: 30 },
  prefs: { notify: true, background: false, hotkey: "" },
}));

const handlers = new Map(), stops = [];
let view = null;
const notes = [], others = [];
const ctx = {
  id: "audio", version: "e2e", dir: path.join(ROOT, "module"), dataDir, lang: "pt", t: (s) => s,
  handle: (ch, fn) => handlers.set(ch, fn), onStop: (fn) => stops.push(fn), log: (...a) => console.log("[log]", ...a),
  emit: (ch, d) => { if (ch === "live") view = d; },
  host: { notify: async (t, b) => { notes.push(b); console.log("[aviso]", b); return true; }, keepAlive: async () => true, on: () => {} },
};
require(path.join(ROOT, "module", "backend.js")).activate(ctx);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  for (let i = 0; i < 100 && !view; i++) await sleep(100);
  if (!view) throw new Error("o helper não respondeu");
  const before = JSON.stringify(view.eps.map((e) => e.apps.filter((a) => a.exe !== "powershell").map((a) => [a.exe, a.vol])));
  // 4 s a -30 dBFS (altura 50), 8 s a -3 dBFS (altura 95, estourou), 12 s a -30 dBFS
  spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(__dirname, "tone.ps1"), "-Device", DEV, "-Pattern", "30:4,3:8,30:12"], { stdio: "ignore" });
  const t0 = Date.now();
  const rows = [];
  while (Date.now() - t0 < 27000) {
    await sleep(500);
    const ep = view.eps.find((e) => e.name.startsWith(DEV));
    const a = ep && ep.apps.find((x) => x.exe === "powershell" && x.on);
    if (!a) continue;
    const s = ((Date.now() - t0) / 1000).toFixed(1).padStart(5);
    rows.push([+s, a.vol]);
    console.log(`${s}s  altura ouvida ${String(a.level).padStart(3)}  volume do app ${(a.vol * 100).toFixed(0).padStart(3)}%  ${a.active ? "BAIXADO −" + a.cutDb + " dB" : ""}`);
  }
  const after = JSON.stringify(view.eps.map((e) => e.apps.filter((a) => a.exe !== "powershell").map((a) => [a.exe, a.vol])));
  const st = handlers.get("state")();
  console.log("\nhistórico:", JSON.stringify(st.history.map((h) => ({ app: h.name, saida: h.epName, baixou_db: h.cutDb, durou_ms: h.ms }))));
  console.log("outros apps intactos (volume na tela):", before === after, before === after ? "" : "\n antes " + before + "\n depois " + after);
  for (const fn of stops) await fn();
  fs.rmSync(dataDir, { recursive: true, force: true });
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
