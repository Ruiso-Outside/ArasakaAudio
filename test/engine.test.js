// Testes do motor com um "Windows de mentira", que mede como o Windows 10/11 (test/real/probe.js):
// o medidor de cada app mostra o som ANTES do volume do app; o da saída mostra a mistura (com o volume dos apps)
// ANTES do volume da saída. npm test
const test = require("node:test");
const assert = require("node:assert");
const { Engine } = require("../module/engine");
const { levelToDb, dbToLin, linToDb } = require("../module/limiter");

const TICK = 50;
class World {
  constructor() {
    this.ep = { id: "EP1", name: "Fones", def: true, vol: 1, db: 0, min: -63.5, max: 0, mute: false };
    this.apps = new Map();   // id -> { exe, name, vol, src }
  }
  add(id, exe, vol, srcDb) { this.apps.set(id, { exe, name: exe, vol, src: dbToLin(srcDb) }); }
  snap() {
    const s = [...this.apps].map(([id, a]) => ({ id, pid: 1, exe: a.exe, name: a.name, vol: a.vol, mute: false, peak: a.src, on: true }));
    const mix = Math.min(1, s.reduce((m, x) => Math.max(m, x.peak * x.vol), 0));
    return { eps: [{ ...this.ep, peak: mix, s }] };
  }
  apply(cmds) {
    for (const c of cmds) {
      if (c.c === "svol") this.apps.get(c.id).vol = c.v;
      if (c.c === "epdb") this.ep.db = c.db;
    }
  }
  heardDb(id) { const a = this.apps.get(id); return linToDb(a.src * a.vol); }
}
function run(eng, w, ms, t, each) {
  const events = [];
  for (let i = 0; i < ms / TICK; i++, t.now += TICK) {
    const r = eng.tick(w.snap(), t.now);
    w.apply(r.cmds); events.push(...r.events);
    if (each) each(r);
  }
  return events;
}

test("app estourou: baixa o volume dele até a altura combinada e depois devolve o volume da pessoa", () => {
  const w = new World(); w.add("spot", "spotify", 0.8, -8); w.add("disc", "discord", 1, -25);
  const eng = new Engine({ cfg: { apps: { "*": { mode: "limit", limit: 80, tol: 3, speed: "rapida" } } } });
  const t = { now: 1000 };
  run(eng, w, 2000, t);
  assert.strictEqual(w.apps.get("spot").vol, 0.8, "abaixo do limite: não mexe");
  // a música ficou alta: -2 dB na fonte => -3,9 dB ouvido, limite -12
  w.apps.get("spot").src = dbToLin(-2);
  const ev = run(eng, w, 3000, t);
  assert.ok(Math.abs(w.heardDb("spot") - levelToDb(80)) < 0.3, "ouvido " + w.heardDb("spot"));
  assert.ok(w.apps.get("spot").vol < 0.4);
  assert.strictEqual(w.apps.get("disc").vol, 1, "o outro app não mexe");
  assert.deepStrictEqual(ev.filter((e) => e.type !== "update").map((e) => e.type), ["start"]);
  assert.ok(ev.some((e) => e.type === "update" && e.cutDb >= 6), "avisa quando o corte aumenta");
  assert.strictEqual(ev[0].exe, "spotify");
  assert.ok(Object.keys(eng.touched()).length === 1);
  // voltou ao normal: sobe sozinho até o volume que a pessoa tinha (0,8)
  w.apps.get("spot").src = dbToLin(-8);
  const ev2 = run(eng, w, 6000, t);
  assert.strictEqual(w.apps.get("spot").vol, 0.8);
  assert.deepStrictEqual(ev2.filter((e) => e.type !== "update").map((e) => e.type), ["end"]);
  assert.ok(ev2[0].cutDb > 7 && ev2[0].ms > 0);
  assert.deepStrictEqual(eng.touched(), {});
});

test("a pessoa mexe no volume durante o corte: o motor aceita e não briga", () => {
  const w = new World(); w.add("a", "chrome", 1, -2);
  const eng = new Engine({ cfg: { apps: { "*": { mode: "limit", limit: 80, tol: 3, speed: "normal" } } } });
  const t = { now: 1000 };
  run(eng, w, 2000, t);
  const cut = w.apps.get("a").vol;
  assert.ok(cut < 0.35);
  w.apps.get("a").vol = cut / 2;      // a pessoa baixou mais ainda no Mixer
  let fights = 0;
  run(eng, w, 1500, t, (r) => { fights += r.cmds.length; });
  assert.strictEqual(fights, 0, "nenhum comando contra a pessoa");
  assert.ok(Math.abs(w.apps.get("a").vol - cut / 2) < 1e-9);
  // o som normaliza: volta ao novo volume da pessoa (metade do original), não ao antigo
  w.apps.get("a").src = dbToLin(-30);
  run(eng, w, 12000, t);
  assert.ok(Math.abs(w.apps.get("a").vol - 0.5) < 0.01, "vol " + w.apps.get("a").vol);
});

test("exceção (nunca mexer): não manda nada", () => {
  const w = new World(); w.add("g", "valorant", 1, 0);
  const eng = new Engine({ cfg: { apps: { "*": { mode: "limit", limit: 50 }, valorant: { mode: "ignore" } } } });
  const t = { now: 1000 };
  let n = 0;
  run(eng, w, 3000, t, (r) => { n += r.cmds.length; });
  assert.strictEqual(n, 0);
  assert.strictEqual(eng.view.eps[0].apps[0].rule.mode, "ignore");
});

test("regra própria do app vence a regra geral", () => {
  const w = new World(); w.add("s", "spotify", 1, -10); w.add("c", "chrome", 1, -10);
  const eng = new Engine({ cfg: { apps: { "*": { mode: "limit", limit: 90 }, spotify: { mode: "limit", limit: 60, tol: 1 } } } });
  const t = { now: 1000 };
  run(eng, w, 3000, t);
  assert.ok(Math.abs(w.heardDb("s") - levelToDb(60)) < 0.3);
  assert.strictEqual(w.apps.get("c").vol, 1);
});

test("desligar no meio do corte devolve o volume", () => {
  const w = new World(); w.add("a", "chrome", 0.7, 0);
  const cfg = { apps: { "*": { mode: "limit", limit: 70 } } };
  const eng = new Engine({ cfg });
  const t = { now: 1000 };
  run(eng, w, 2000, t);
  assert.ok(w.apps.get("a").vol < 0.2);
  w.apply(eng.restoreAll());
  assert.strictEqual(w.apps.get("a").vol, 0.7);
  eng.configure({ ...cfg, enabled: false });
  let n = 0;
  run(eng, w, 2000, t, (r) => { n += r.cmds.length; });
  assert.strictEqual(n, 0);
  assert.strictEqual(w.apps.get("a").vol, 0.7);
});

test("desligar pela configuração (sem restoreAll) também devolve", () => {
  const w = new World(); w.add("a", "chrome", 0.7, 0);
  const cfg = { apps: { "*": { mode: "limit", limit: 70 } } };
  const eng = new Engine({ cfg });
  const t = { now: 1000 };
  run(eng, w, 2000, t);
  eng.configure({ ...cfg, enabled: false });
  run(eng, w, 1000, t);
  assert.strictEqual(w.apps.get("a").vol, 0.7);
  assert.deepStrictEqual(eng.touched(), {});
});

test("volumes salvos de uma execução que caiu são restaurados", () => {
  const w = new World(); w.add("a", "chrome", 0.1, -40);
  const eng = new Engine({ cfg: { apps: { "*": { mode: "limit", limit: 80 } } }, saved: { "s:a": { ep: "EP1", v: 0.9 } } });
  const t = { now: 1000 };
  run(eng, w, 1000, t);
  assert.strictEqual(w.apps.get("a").vol, 0.9);
});

test("limite geral da saída: baixa o volume da saída (dB) e devolve depois", () => {
  const w = new World(); w.add("a", "chrome", 1, -3); w.ep.db = -5;
  const eng = new Engine({ cfg: { apps: { "*": { mode: "off" } }, outputs: { EP1: { mode: "limit", limit: 75, tol: 2, speed: "rapida" } } } });
  const t = { now: 1000 };
  run(eng, w, 2000, t);
  // ouvido = medidor (antes do volume) + volume da saída = -3 + db  -> limite -15
  assert.ok(Math.abs(-3 + w.ep.db - levelToDb(75)) < 0.3, "db " + w.ep.db);
  w.apps.get("a").src = dbToLin(-30);
  run(eng, w, 8000, t);
  assert.strictEqual(w.ep.db, -5);
});

test("vários processos do mesmo app (abas) baixam juntos", () => {
  const w = new World(); w.add("t1", "chrome", 1, -1); w.add("t2", "chrome", 0.5, -30);
  const eng = new Engine({ cfg: { apps: { "*": { mode: "limit", limit: 80 } } } });
  const t = { now: 1000 };
  run(eng, w, 2000, t);
  const k = w.apps.get("t1").vol;
  assert.ok(k < 0.4);
  assert.ok(Math.abs(w.apps.get("t2").vol - 0.5 * k) < 0.01, "mesma proporção");
  assert.strictEqual(eng.view.eps[0].apps.length, 1);
});
