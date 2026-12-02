// Testes da subida (som baixo demais sobe até a altura mínima), sem som de verdade. npm test
const test = require("node:test");
const assert = require("node:assert");
const { Limiter, dbToLin, linToDb, levelToDb } = require("../module/limiter");
const { Engine } = require("../module/engine");

const TICK = 50;
const repeat = (db, ms) => Array(Math.round(ms / TICK)).fill(db);
function run(lim, levels, t0) {
  const gains = []; let t = t0;
  for (const db of levels) { gains.push(lim.update(db, t)); t += TICK; }
  return gains;
}
const B = (o) => new Limiter({ limitDb: -12, tolDb: 3, speed: "normal", boost: true, floorDb: -24, maxBoostDb: 12, ...o });

test("som baixo por uns segundos: sobe devagar até a altura mínima", () => {
  const lim = B();
  const g = run(lim, repeat(-32, 15000), 1000);     // 8 dB abaixo da altura mínima
  assert.strictEqual(g[Math.round(1900 / TICK)], 0, "espera ~2 s antes de subir");
  for (let i = 1; i < g.length; i++) assert.ok(g[i] - g[i - 1] <= 1.5 * TICK / 1000 + 1e-9, "sobe no máximo 1,5 dB/s");
  const end = g.at(-1);
  assert.ok(end > 6.5 && end <= 8.01, "chega perto da altura mínima (−1 dB de folga): " + end);
});

test("não passa do aumento máximo", () => {
  const lim = B({ maxBoostDb: 6 });
  const g = run(lim, repeat(-45, 20000), 1000);
  assert.strictEqual(Math.max(...g), 6);
});

test("silêncio e pausa não sobem (não aumenta chiado)", () => {
  const lim = B();
  const g = run(lim, repeat(-Infinity, 10000), 1000);
  assert.ok(g.every((x) => x === 0));
  const g2 = run(lim, repeat(-70, 10000), 20000);   // ruído de fundo abaixo do "silêncio"
  assert.ok(g2.every((x) => x === 0));
});

test("depois de subir, uma parte alta chega: corta rápido e nunca passa do limite", () => {
  const lim = B();
  run(lim, repeat(-34, 15000), 1000);
  assert.ok(lim.boostDb > 8);
  const g = run(lim, repeat(-4, 3000), 16000);          // propaganda alta
  const heard = g.map((x) => -4 + x);
  const firstOk = heard.findIndex((h) => h <= -12 + 0.01);
  assert.ok(firstOk >= 0 && firstOk * TICK <= 450, "corta em " + firstOk * TICK + " ms");
  assert.ok(heard.slice(firstOk).every((h) => h <= -12 + 0.01));
  assert.ok(lim.boostDb < 5, "a subida vai sumindo enquanto está alto: " + lim.boostDb);
});

test("a subida nunca empurra o som acima da altura máxima", () => {
  const lim = B({ floorDb: -12, maxBoostDb: 20 });     // altura mínima = máxima
  const g = run(lim, repeat(-20, 20000), 1000);
  assert.ok(Math.max(...g) <= 8 + 1e-9, "no máximo até o limite: " + Math.max(...g));
});

test("som baixo e constante: subida estável (sem bombear)", () => {
  const lim = B();
  const lv = []; for (let i = 0; i < 600; i++) lv.push(-34 + (i % 7 === 0 ? 3 : 0) - (i % 3));
  const g = run(lim, lv, 1000);
  const tail = g.slice(400);
  assert.ok(Math.max(...tail) - Math.min(...tail) < 1.5, `variação ${Math.min(...tail)}..${Math.max(...tail)}`);
});

test("sem boost, nada muda (comportamento antigo)", () => {
  const lim = new Limiter({ limitDb: -12, tolDb: 3 });
  assert.ok(run(lim, repeat(-40, 10000), 1000).every((x) => x === 0));
});

// ------------------------------------------------------------------ no motor
class World {
  constructor() { this.apps = new Map(); this.fines = new Map(); }
  add(id, pid, exe, vol, srcDb) { this.apps.set(id, { pid, exe, vol, src: dbToLin(srcDb) }); }
  snap() {
    const s = [...this.apps].map(([id, a]) => ({ id, pid: a.pid, exe: a.exe, name: a.exe, vol: a.vol, mute: false, peak: a.src, on: true }));
    const fine = [...this.fines].map(([pid, f]) => { const a = [...this.apps.values()].find((x) => x.pid === pid); const inn = a.src * a.vol * f.gain; const r = { pid, ep: "EP1", run: f.run, in: inn, out: Math.min(inn, f.ceil), cut: inn > f.ceil ? 20 * Math.log10(inn / f.ceil) : 0, lat: 33 }; f.run = true; return r; });
    return { eps: [{ id: "EP1", name: "Fones", def: true, vol: 1, db: 0, min: -63, max: 0, mute: false, peak: 0, s }], fine };
  }
  apply(cmds) {
    for (const c of cmds) {
      if (c.c === "svol") this.apps.get(c.id).vol = c.v;
      if (c.c === "fine") { const f = this.fines.get(c.pid); if (f) Object.assign(f, c); else this.fines.set(c.pid, { ...c, run: false }); if (c.sid) this.apps.get(c.sid).vol = c.hold; }
      if (c.c === "unfine") this.fines.delete(c.pid);
    }
  }
}
function go(eng, w, ms, t) { for (let i = 0; i < ms / TICK; i++, t.now += TICK) w.apply(eng.tick(w.snap(), t.now).cmds); }
const RULE = (o) => ({ apps: { "*": { mode: "off" }, video: { mode: "limit", limit: 80, tol: 3, speed: "normal", boost: true, floor: 60, maxBoost: 12, ...o } } });

test("modo normal: sobe o volume do app até 100% (o espaço que existe)", () => {
  const w = new World(); w.add("v", 1, "video", 0.5, -40);   // muito baixo; app em 50% => espaço de 6 dB
  const eng = new Engine({ cfg: RULE() });
  const t = { now: 1000 };
  go(eng, w, 15000, t);
  assert.ok(w.apps.get("v").vol > 0.98, "subiu até ~100%: " + w.apps.get("v").vol);
  const a = eng.view.eps[0].apps[0];
  assert.ok(a.boostDb > 5.5 && !a.noRoom);
  // o som normaliza (fica alto): volta ao volume da pessoa
  w.apps.get("v").src = dbToLin(-8);
  go(eng, w, 15000, t);
  assert.ok(Math.abs(w.apps.get("v").vol - 0.5) < 0.01, "voltou a 50%: " + w.apps.get("v").vol);
});

test("modo normal com o app já em 100%: avisa que não há espaço e não mexe", () => {
  const w = new World(); w.add("v", 1, "video", 1, -40);
  const eng = new Engine({ cfg: RULE() });
  const t = { now: 1000 }; let n = 0;
  for (let i = 0; i < 200; i++, t.now += TICK) { const r = eng.tick(w.snap(), t.now); n += r.cmds.length; w.apply(r.cmds); }
  assert.strictEqual(n, 0);
  assert.ok(eng.view.eps[0].apps[0].noRoom);
});

test("modo fino: amplifica de verdade, mesmo com o app em 100%", () => {
  const w = new World(); w.add("v", 1, "video", 1, -34);   // 10 dB abaixo da altura mínima (60 = -24 dB)
  const eng = new Engine({ cfg: RULE({ fine: true }) });
  const t = { now: 1000 };
  go(eng, w, 20000, t);
  const f = w.fines.get(1);
  assert.ok(f.gain > 1000 * dbToLin(8), "ganho da cópia acima de 1000×: " + f.gain);
  const heard = linToDb(Math.min(w.apps.get("v").src * w.apps.get("v").vol * f.gain, f.ceil));
  assert.ok(heard > levelToDb(60) - 3 && heard <= levelToDb(60), "perto da altura mínima: " + heard);
  assert.ok(!eng.view.eps[0].apps[0].noRoom);
});
