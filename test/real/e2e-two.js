// Teste real do bug da 1.1.0 (Windows): o app tem sessão em DUAS saídas (tocando na "Saída Digital" e parada no monitor
// HDMI), como o Edge no fone e nas caixas. Esperado: uma cópia só, na saída onde toca; nada de recriar/desligar a cópia
// nem mexer no volume do app depois que o modo fino entrou (antes, a cada 3 s a música perdia um pedaço).
// Uso: node test/real/e2e-two.js ["Saída tocando"] ["Saída parada"]
// (o que segue é o teste do modo fino, adaptado)
// Tom baixo com "explosões" curtas (0,3 s). Com o modo fino, só os picos devem ser cortados (no teto: limite 70 + folga 2
// = -16 dBFS), o trecho baixo passa igual, o app original fica em 0,1% e o atraso fica perto de 30 ms.
// Toca um tom numa saída (padrão: "Saída Digital", que costuma não ter nada ligado) com um trecho baixo, um trecho que
// estoura e outro baixo. Só o app do teste (powershell) tem regra; todo o resto fica "sem limite", então nenhum outro
// app é mexido. Mostra o volume do app do teste ao longo do tempo, o histórico e o aviso.
// Uso: node test/real/e2e.js ["Nome da saída"]
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const DEV = process.argv[2] || "Saída Digital";
const ALSO = process.argv[3] || "2460G5";
const ROOT = path.join(__dirname, "..", "..");
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "arasaka-audio-e2e-"));
// limite 70 (= -18 dBFS), folga 3 dB, reação rápida, só para o app do teste
fs.writeFileSync(path.join(dataDir, "config.json"), JSON.stringify({
  cfg: { enabled: true, apps: { "*": { mode: "off" }, powershell: { mode: "limit", limit: 70, tol: 2, speed: "normal", fine: true } }, outputs: {}, maxCut: 30 },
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
// espiona os comandos que vão para o helper
const cp = require("child_process"), realSpawn = cp.spawn, sent = [], cmdsT = [];
cp.spawn = (...a) => { const p = realSpawn(...a); if (String(a[1]).includes("helper.ps1")) { const w = p.stdin.write.bind(p.stdin); p.stdin.write = (d, ...r) => { sent.push(String(d)); cmdsT.push({ t: Date.now() - (globalThis.T0 || Date.now()), c: JSON.parse(String(d)) }); return w(d, ...r); }; } return p; };
require(path.join(ROOT, "module", "backend.js")).activate(ctx);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  for (let i = 0; i < 100 && !view; i++) await sleep(100);
  if (!view) throw new Error("o helper não respondeu");
  const before = JSON.stringify(view.eps.map((e) => e.apps.filter((a) => a.exe !== "powershell").map((a) => [a.exe, a.vol])));
  // baixo (-30 dBFS) com 3 explosões de 0,3 s a -3 dBFS
  spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(__dirname, "tone.ps1"), "-Device", DEV, "-Pattern", "20:22", "-Also", ALSO], { stdio: "ignore" });
  const t0 = Date.now(); globalThis.T0 = t0;
  let maxMix = 0, maxApp = 0, minVol = 1, lat = 0, ready = false, turnedOff = false;
  while (Date.now() - t0 < 20000) {
    await sleep(40);
    const ep = view.eps.find((e) => e.name.startsWith(DEV));
    const a = ep && ep.apps.find((x) => x.exe === "powershell" && x.on);
    if (!a) continue;
    const t = (Date.now() - t0) / 1000;
    if (a.fine && a.fine.ready) { ready = true; lat = a.fine.lat; }
    maxMix = Math.max(maxMix, ep.level); maxApp = Math.max(maxApp, a.level);
    if (Math.round(t * 25) % 50 === 0) console.log(`${t.toFixed(1).padStart(5)}s  vol ${String(Math.round(a.vol * 1000) / 10).padStart(5)}%  saída ${String(ep.level).padStart(3)}  app ${String(a.level).padStart(3)} (sem corte ${String(a.baseLevel).padStart(3)})  ${a.fine ? (a.fine.err ? "ERRO " + a.fine.err : a.fine.ready ? "fino ok " + a.fine.lat + " ms" : "fino abrindo") : ""}  ${a.active ? "PICO −" + a.cutDb + " dB" : ""}`);
  }
  console.log(`
maior altura na saída: ${maxMix} (teto ~73 = -16 dBFS; sem o modo fino seria 95) · modo fino pronto: ${ready} · atraso ${lat} ms`);
  const after = JSON.stringify(view.eps.map((e) => e.apps.filter((a) => a.exe !== "powershell").map((a) => [a.exe, a.vol])));
  const st = handlers.get("state")();
  console.log("\nhistórico:", JSON.stringify(st.history.map((h) => ({ app: h.name, saida: h.epName, baixou_db: h.cutDb, durou_ms: h.ms }))));
  console.log("outros apps intactos (volume na tela):", before === after, before === after ? "" : "\n antes " + before + "\n depois " + after);
  // prova: todo comando que mexe em volume foi para a sessão do app do teste (o id da sessão traz o caminho do programa)
  const cmds = sent.map((l) => JSON.parse(l));
  const tonePid = (cmds.find((c) => c.c === "fine" && c.pid) || {}).pid;
  const vol = cmds.filter((c) => c.id || c.sid);
  // só a sessão do processo do tom pode receber comandos (o id da sessão termina com o pid; nunca a cópia de outro Arasaka Audio)
  const others = vol.filter((c) => { const id = c.id || c.sid; return !/powershell\.exe/i.test(id) || /3F1B6C0E-58D2-4E07-9A3D-AA5A0D10F1E0/i.test(id) || (tonePid && !id.endsWith("%b" + tonePid)); });
  // depois que o modo fino entrou (3 s), só pode haver a reconfirmação da cópia (fine sem sid), sempre na mesma saída
  const late = cmdsT.filter((x) => x.t > 3000).map((x) => x.c);
  const bad = late.filter((c) => c.c !== "fine" || c.sid || c.gain === 0);
  const eps = new Set(late.filter((c) => c.c === "fine").map((c) => c.ep));
  console.log(`depois de 3 s: ${late.length} comandos, problemas (svol/unfine/troca/recriar): ${bad.length}, saídas pedidas para a cópia: ${eps.size}`, bad.length ? JSON.stringify(bad.slice(0, 5)) : "");
  console.log(`comandos ao helper: ${cmds.length} (${[...new Set(cmds.map((c) => c.c))].join(", ")}) · de volume: ${vol.length} · para outros apps: ${others.length}`, others.length ? JSON.stringify(others) : "");
  for (const fn of stops) await fn();
  fs.rmSync(dataDir, { recursive: true, force: true });
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
