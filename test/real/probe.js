// Teste real (Windows): o medidor de pico vem antes ou depois do volume? Toca um tom constante numa saída
// e muda o volume do app e da saída, olhando o que o medidor mostra. Restaura os volumes no fim.
// Uso: node test/real/probe.js "Saída Digital"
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
const find = () => {
  const ep = last && last.eps.find((e) => e.name.startsWith(DEV));
  const s = ep && ep.s.find((x) => x.exe === "powershell" && x.on);
  return { ep, s };
};
const db = (x) => (x > 0 ? (20 * Math.log10(x)).toFixed(1) : "-inf");
const show = (label) => { const { ep, s } = find(); console.log(label.padEnd(28), "saída vol", ep && ep.db.toFixed(1), "dB pico", ep && db(ep.peak), "| app vol", s && s.vol, "pico", s && db(s.peak)); };

(async () => {
  await sleep(2500);
  spawn("powershell.exe", [...PS, path.join(__dirname, "tone.ps1"), "-Device", DEV, "-Pattern", "6:14"], { stdio: "ignore" });
  await sleep(2500);
  const { ep, s } = find();
  if (!ep || !s) { console.log("não achei o tom na saída", DEV, last && last.eps.map((e) => e.name)); process.exit(1); }
  const epDb0 = ep.db, sv0 = s.vol;
  for (let i = 0; i < 3; i++) { show("tom -6 dBFS, tudo normal"); await sleep(300); }
  send({ c: "svol", ep: ep.id, id: s.id, v: 0.5 }); await sleep(800);
  for (let i = 0; i < 3; i++) { show("app em 0.5 (-6 dB)"); await sleep(300); }
  send({ c: "svol", ep: ep.id, id: s.id, v: sv0 });
  send({ c: "epdb", ep: ep.id, db: epDb0 - 10 }); await sleep(800);
  for (let i = 0; i < 3; i++) { show("saída -10 dB"); await sleep(300); }
  send({ c: "epdb", ep: ep.id, db: epDb0 }); await sleep(500);
  show("restaurado");
  send({ c: "quit" });
})();
