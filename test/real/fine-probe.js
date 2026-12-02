// Teste real do modo fino (Windows): captura o som de um app de teste (tom na "Saída Digital"), limita com teto de
// -20 dBFS e toca de novo na mesma saída. Confere: a captura continua com o app original mudo? quanto corta? qual o atraso?
// Uso: node test/real/fine-probe.js ["Nome da saída"]
const { spawn } = require("child_process");
const path = require("path");
const readline = require("readline");

const DEV = process.argv[2] || "Saída Digital";
const PS = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"];
const helper = spawn("powershell.exe", [...PS, path.join(__dirname, "..", "..", "module", "win", "helper.ps1"), "-Rate", "100"], { stdio: ["pipe", "pipe", "inherit"] });
const send = (o) => helper.stdin.write(JSON.stringify(o) + "\n");
let last = null;
readline.createInterface({ input: helper.stdout }).on("line", (l) => { try { const m = JSON.parse(l); if (m.t === "snap") last = m; else console.log(l); } catch { console.log("?", l); } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const db = (x) => (x > 0 ? (20 * Math.log10(x)).toFixed(1) : "-inf").padStart(6);

(async () => {
  await sleep(2500);
  // 3 s baixo, 5 s alto, 3 s baixo, 5 s alto, 3 s baixo
  spawn("powershell.exe", [...PS, path.join(__dirname, "tone.ps1"), "-Device", DEV, "-Pattern", "30:3,3:5,30:3,3:5,30:3"], { stdio: "ignore" });
  await sleep(2500);
  const ep = last.eps.find((e) => e.name.startsWith(DEV));
  const s = ep && ep.s.find((x) => x.exe === "powershell" && x.on && !x.self);
  if (!s) { console.log("não achei o tom"); process.exit(1); }
  // o Windows guarda mudo/volume por programa: começa limpo
  send({ c: "smute", ep: ep.id, id: s.id, m: false }); send({ c: "svol", ep: ep.id, id: s.id, v: 1 });
  await sleep(300);
  send({ c: "fine", ep: ep.id, pid: s.pid, ceil: Math.pow(10, -20 / 20), gain: 1, rel: 150 });
  const t0 = Date.now();
  let muted = false;
  while (Date.now() - t0 < 14000) {
    await sleep(500);
    const t = (Date.now() - t0) / 1000;
    // como o modo fino de verdade: app original em 0,1% e a captura compensada ×1000
    if (!muted && t > 2) { send({ c: "svol", ep: ep.id, id: s.id, v: 0.001 }); send({ c: "fine", ep: ep.id, pid: s.pid, ceil: Math.pow(10, -20 / 20), gain: 1000, rel: 150 }); muted = true; console.log("--- app original em 0,1%, modo fino compensando ---"); }
    const e = last.eps.find((x) => x.id === ep.id);
    const f = (last.fine || []).find((x) => x.pid === s.pid) || {};
    const ss = e.s.find((x) => x.id === s.id) || {};
    console.log(`${t.toFixed(1).padStart(5)}s  app pico ${db(ss.peak)} vol=${ss.vol}  | fino: rodando=${f.run} entrada ${db(f.in)} saída ${db(f.out)} corte ${(f.cut || 0).toFixed(1)} dB atraso ${f.lat} ms pacotes ${f.pk} estalos ${f.und} ${f.err || ""} | mistura da saída ${db(e.peak)} mudo=${ss.mute}`);
  }
  send({ c: "svol", ep: ep.id, id: s.id, v: 1 });
  send({ c: "unfine", pid: s.pid });
  await sleep(500);
  send({ c: "quit" });
})();
