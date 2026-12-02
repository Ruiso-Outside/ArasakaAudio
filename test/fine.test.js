// Testes do modo fino no motor, com um helper de mentira que se comporta como o de verdade (test/real/fine-probe.js):
// a captura vem DEPOIS do volume do app (por isso o original fica em 0,1% e a cópia é compensada ×1000), o limitador
// rápido segura os picos no teto e a cópia só "roda" um tique depois de pedida. npm test
const test = require("node:test");
const assert = require("node:assert");
const { Engine } = require("../module/engine");
const { levelToDb, dbToLin, linToDb } = require("../module/limiter");

const TICK = 50;
class World {
  constructor() {
    this.ep = { id: "EP1", name: "Fones", def: true, vol: 1, db: 0, min: -63.5, max: 0, mute: false };
    this.apps = new Map();   // id -> { pid, exe, vol, src }
    this.fines = new Map();  // pid -> { ceil, gain, rel, run }
    this.fail = false;
    this.log = [];
  }
  add(id, pid, exe, vol, srcDb) { this.apps.set(id, { pid, exe, vol, src: dbToLin(srcDb), mute: false }); }
  snap() {
    const s = [...this.apps].map(([id, a]) => ({ id, pid: a.pid, exe: a.exe, name: a.exe, vol: a.vol, mute: a.mute, peak: a.src, on: true }));
    const fine = [...this.fines].map(([pid, f]) => {
      if (this.fail) return { pid, ep: "EP1", run: false, err: "captura do app indisponível", cut: 0, in: 0, out: 0, lat: 0 };
      const a = [...this.apps.values()].find((x) => x.pid === pid);
      const inn = a ? a.src * a.vol * f.gain : 0;
      const out = Math.min(inn, f.ceil);
      return { pid, ep: "EP1", run: f.run, cut: inn > f.ceil ? 20 * Math.log10(inn / f.ceil) : 0, in: inn, out, lat: 33 };
    });
    for (const f of this.fines.values()) f.run = true;   // começa a tocar no tique seguinte
    // a sessão da própria cópia aparece no Mixer: o motor tem de ignorar
    if (this.fines.size) s.push({ id: "self", pid: 999, exe: "powershell", name: "Arasaka Audio · modo fino", vol: 1, mute: false, peak: 0.1, on: true, self: true });
    return { eps: [{ ...this.ep, peak: 0, s }], fine };
  }
  apply(cmds) {
    for (const c of cmds) {
      this.log.push(c);
      if (c.c === "svol") { const a = this.apps.get(c.id); if (a) a.vol = c.v; else throw new Error("mexeu em sessão desconhecida: " + c.id); }
      if (c.c === "fine") {
        const f = this.fines.get(c.pid); if (f) Object.assign(f, c); else this.fines.set(c.pid, { ...c, run: false });
        if (c.sid) { assert.ok(this.fines.get(c.pid).run, "só troca o original pela cópia com a cópia rodando"); this.apps.get(c.sid).vol = c.hold; }
      }
      if (c.c === "unfine") this.fines.delete(c.pid);
    }
  }
  heardDb(pid) {   // o que a pessoa ouve daquele app: cópia (se houver) + o original
    const a = [...this.apps.values()].find((x) => x.pid === pid);
    const f = this.fines.get(pid);
    const copy = f && f.run && !this.fail ? Math.min(a.src * a.vol * f.gain, f.ceil) : 0;
    return linToDb(copy + a.src * a.vol);
  }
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
const FINE = (extra) => ({ apps: { "*": { mode: "off" }, game: { mode: "limit", limit: 70, tol: 2, speed: "normal", fine: true, ...extra } } });

test("modo fino: cala o original (0,1%), a cópia toca no volume da pessoa e trava os picos no teto", () => {
  const w = new World(); w.add("g", 10, "game", 0.8, -30); w.add("o", 20, "spotify", 1, -3);
  const eng = new Engine({ cfg: FINE() });
  const t = { now: 1000 };
  run(eng, w, 1500, t);   // o primeiro segundo do modo fino é a troca e não conta como estouro
  assert.strictEqual(w.apps.get("g").vol, 0.001, "original em 0,1%");
  const f = w.fines.get(10);
  assert.ok(f && f.run, "cópia rodando");
  assert.strictEqual(f.gain, 800, "compensa: 0,8 / 0,001");
  assert.ok(Math.abs(w.heardDb(10) - (-30 + linToDb(0.8))) < 0.05, "som normal: igual ao de antes");
  assert.strictEqual(w.apps.get("o").vol, 1, "outro app sem modo fino: intacto");
  // uma explosão: o pico passa só pelo teto (limite 70 + folga 2 = -16 dBFS)
  w.apps.get("g").src = dbToLin(-1);
  const ev = run(eng, w, 300, t);
  assert.ok(Math.abs(w.heardDb(10) - (levelToDb(70) + 2)) < 0.1, "ouvido " + w.heardDb(10));
  assert.strictEqual(w.apps.get("g").vol, 0.001, "o volume do app não é mexido no estouro");
  const v = eng.view.eps[0].apps.find((a) => a.exe === "game");
  assert.ok(v.fine.ready && v.active && v.cutDb > 10);
  assert.strictEqual(v.vol, 0.8, "a tela mostra o volume da pessoa, não o 0,1%");
  assert.ok(ev.some((e) => e.type === "start" && e.fine), "episódio no histórico");
  assert.ok(!eng.view.eps[0].apps.some((a) => a.name.includes("modo fino")), "a cópia não aparece como app");
});

test("modo fino só cala o original depois que a cópia está tocando", () => {
  const w = new World(); w.add("g", 10, "game", 1, -20);
  const eng = new Engine({ cfg: FINE() });
  const all = [];
  for (let i = 0; i < 4; i++) { const r = eng.tick(w.snap(), 1000 + i * 50); w.apply(r.cmds); all.push(...r.cmds); }
  const first = all.find((c) => c.c === "fine");
  assert.strictEqual(first.gain, 0, "a cópia abre calada");
  assert.ok(!all.some((c) => c.c === "svol"), "o original nunca é abaixado por fora da troca");
  const sw = all.find((c) => c.sid === "g");
  assert.ok(sw && sw.hold === 0.001 && sw.gain === 1000, "troca num passo só: " + JSON.stringify(sw));
  assert.strictEqual(w.apps.get("g").vol, 0.001);
});

test("desligar o modo fino devolve o volume exato e só então desliga a cópia", () => {
  const w = new World(); w.add("g", 10, "game", 0.65, -20);
  const eng = new Engine({ cfg: FINE() });
  const t = { now: 1000 };
  run(eng, w, 500, t);
  eng.configure(FINE({ fine: false }));
  const r = eng.tick(w.snap(), t.now); w.apply(r.cmds);
  const iv = r.cmds.findIndex((c) => c.c === "svol" && c.v === 0.65), iu = r.cmds.findIndex((c) => c.c === "unfine");
  assert.ok(iv >= 0 && iu > iv, JSON.stringify(r.cmds));
  assert.strictEqual(w.apps.get("g").vol, 0.65);
  assert.strictEqual(w.fines.size, 0);
});

test("desligar tudo (restoreAll) também desfaz o modo fino", () => {
  const w = new World(); w.add("g", 10, "game", 0.5, -20);
  const eng = new Engine({ cfg: FINE() });
  const t = { now: 1000 };
  run(eng, w, 500, t);
  w.apply(eng.restoreAll());
  assert.strictEqual(w.apps.get("g").vol, 0.5);
  assert.strictEqual(w.fines.size, 0);
});

test("a pessoa mexe no volume do app no Mixer: vira o novo volume da cópia", () => {
  const w = new World(); w.add("g", 10, "game", 1, -20);
  const eng = new Engine({ cfg: FINE() });
  const t = { now: 1000 };
  run(eng, w, 1000, t);
  w.apps.get("g").vol = 0.3;           // arrastou o controle no Mixer
  run(eng, w, 1000, t);
  assert.strictEqual(w.apps.get("g").vol, 0.001, "o original volta a ficar calado");
  assert.strictEqual(w.fines.get(10).gain, 300, "a cópia toca em 30%");
  assert.ok(Math.abs(w.heardDb(10) - (-20 + linToDb(0.3))) < 0.05);
});

test("se o Windows não deixa capturar, volta ao modo normal sozinho", () => {
  const w = new World(); w.add("g", 10, "game", 1, -1); w.fail = true;
  const eng = new Engine({ cfg: FINE() });
  const t = { now: 1000 };
  run(eng, w, 3000, t);
  const v = eng.view.eps[0].apps[0];
  assert.ok(v.fine && v.fine.err, "mostra o erro");
  assert.ok(w.apps.get("g").vol > 0.05 && w.apps.get("g").vol < 0.6, "limita pelo volume, como no modo normal: " + w.apps.get("g").vol);
  assert.strictEqual(w.fines.size, 0, "desligou a cópia que falhou");
});

test("o Arasaka Audio caiu com o app em 0,1% e o app reiniciou: o volume da pessoa volta", () => {
  const w = new World(); w.add("novo", 77, "game", 0.001, -20);
  const eng = new Engine({ cfg: { apps: { "*": { mode: "off" } } }, saved: { "s:velho": { ep: "EP1", v: 0.8, exe: "game", set: 0.001 } } });
  const t = { now: 1000 };
  run(eng, w, 200, t);
  assert.strictEqual(w.apps.get("novo").vol, 0.8);
});

test("touched() guarda o programa e o volume posto, para a restauração acima", () => {
  const w = new World(); w.add("g", 10, "game", 0.8, -20);
  const eng = new Engine({ cfg: FINE() });
  const t = { now: 1000 };
  run(eng, w, 500, t);
  assert.deepStrictEqual(eng.touched(), { "s:g": { ep: "EP1", v: 0.8, exe: "game", set: 0.001 } });
});

test("a troca do original pela cópia (primeiro segundo) não vira estouro no histórico", () => {
  const w = new World(); w.add("g", 10, "game", 1, -1);   // já começa alto
  const eng = new Engine({ cfg: FINE() });
  const t = { now: 1000 };
  const ev = run(eng, w, 700, t);
  assert.ok(!ev.some((e) => e.type === "start" && e.fine), JSON.stringify(ev));
  const ev2 = run(eng, w, 1000, t);
  assert.ok(ev2.some((e) => e.type === "start" && e.fine), "depois do primeiro segundo, o pico conta");
});

test("app fechado no modo fino (Windows guardou 0,1%) volta com o volume da pessoa ao abrir de novo", () => {
  const w = new World(); w.add("g", 10, "game", 0.7, -20);
  const eng = new Engine({ cfg: FINE() });
  const t = { now: 1000 };
  run(eng, w, 1500, t);
  assert.strictEqual(w.apps.get("g").vol, 0.001);
  w.apps.delete("g"); w.fines.delete(10);            // fechou o jogo
  run(eng, w, 200, t);
  assert.ok(Object.values(eng.touched()).some((v) => v.exe === "game" && v.v === 0.7), "lembra para depois (e sobrevive a reiniciar)");
  eng.configure({ apps: { "*": { mode: "off" } } });  // mesmo sem modo fino agora
  w.add("g2", 11, "game", 0.001, -20);               // abriu de novo: o Windows trouxe 0,1%
  run(eng, w, 200, t);
  assert.strictEqual(w.apps.get("g2").vol, 0.7);
});

test("app fechado com o volume cortado (modo normal) também volta certo", () => {
  const w = new World(); w.add("a", 5, "chrome", 0.9, -1);
  const eng = new Engine({ cfg: { apps: { "*": { mode: "limit", limit: 70 } } } });
  const t = { now: 1000 };
  run(eng, w, 1500, t);
  const cut = w.apps.get("a").vol;
  assert.ok(cut < 0.3);
  w.apps.delete("a");
  run(eng, w, 100, t);
  w.add("b", 6, "chrome", cut, -40);
  run(eng, w, 200, t);
  assert.strictEqual(w.apps.get("b").vol, 0.9);
});


// ------------------------------------------------------------------ app com sessões em duas saídas (bug da 1.1.0)
// O Edge tinha uma sessão tocando no fone e outra parada nas caixas, do MESMO processo. As duas pediam a cópia do modo
// fino para saídas diferentes e, a cada 3 s, uma tomava a cópia da outra: a cópia era desligada e religada e o volume
// do Edge voltava ao modo normal por um instante (a música "perdia um pedaço").
class World2 {
  constructor() {
    this.eps = { FONE: { def: true }, CAIXA: { def: false } };
    this.apps = new Map();   // id -> { ep, pid, exe, vol, src, on }
    this.fines = new Map();  // pid -> { ep, gain, ceil, run }
    this.log = [];
  }
  add(id, ep, pid, exe, vol, srcDb, on = true) { this.apps.set(id, { ep, pid, exe, vol, src: dbToLin(srcDb), on }); }
  snap() {
    const fine = [...this.fines].map(([pid, f]) => { const r = { pid, ep: f.ep, run: f.run, cut: 0, in: 0.01, out: 0.01, lat: 33 }; f.run = true; return r; });
    return {
      eps: Object.entries(this.eps).map(([id, e]) => ({ id, name: id, def: e.def, vol: 1, db: 0, min: -63, max: 0, mute: false, peak: 0,
        s: [...this.apps].filter(([, a]) => a.ep === id).map(([sid, a]) => ({ id: sid, pid: a.pid, exe: a.exe, name: a.exe, vol: a.vol, mute: false, peak: a.on ? a.src : 0, on: a.on })) })),
      fine,
    };
  }
  apply(cmds) {
    for (const c of cmds) {
      this.log.push(c);
      if (c.c === "svol") this.apps.get(c.id).vol = c.v;
      if (c.c === "fine") {
        const f = this.fines.get(c.pid);
        // como o helper: a mesma cópia (por processo) pedida para outra saída é recriada do zero
        if (f && f.ep !== c.ep) { this.fines.delete(c.pid); this.log.push({ c: "RECRIOU", pid: c.pid }); }
        const g = this.fines.get(c.pid); if (g) Object.assign(g, c); else this.fines.set(c.pid, { ...c, run: false });
        if (c.sid) this.apps.get(c.sid).vol = c.hold;
      }
      if (c.c === "unfine") { this.fines.delete(c.pid); this.log.push({ c: "DESLIGOU", pid: c.pid }); }
    }
  }
}
function run2(eng, w, ms, t) { for (let i = 0; i < ms / TICK; i++, t.now += TICK) w.apply(eng.tick(w.snap(), t.now).cmds); }

test("mesmo processo com sessão em duas saídas: uma cópia só, na saída onde está tocando, sem cortes", () => {
  const w = new World2();
  w.add("fone", "FONE", 17964, "msedge", 0.45, -20, true);
  w.add("caixa", "CAIXA", 17964, "msedge", 1, -20, false);   // parada nas caixas
  const eng = new Engine({ cfg: { apps: { "*": { mode: "off" }, msedge: { mode: "limit", limit: 38, tol: 3, speed: "rapida", fine: true } } } });
  const t = { now: 1000 };
  run2(eng, w, 2000, t);
  const start = w.log.length;
  run2(eng, w, 15000, t);
  const later = w.log.slice(start);
  assert.ok(!later.some((c) => c.c === "RECRIOU" || c.c === "DESLIGOU"), "a cópia nunca é recriada nem desligada: " + JSON.stringify(later.filter((c) => c.c !== "fine")));
  assert.ok(!later.some((c) => c.c === "svol"), "o volume do Edge não mexe mais: " + JSON.stringify(later.filter((c) => c.c === "svol")));
  assert.ok(later.filter((c) => c.c === "fine").every((c) => c.ep === "FONE"), "a cópia toca no fone");
  assert.strictEqual(w.apps.get("fone").vol, 0.001);
  assert.strictEqual(w.apps.get("caixa").vol, 1, "a sessão parada das caixas não é tocada");
});

test("o app troca de saída (fone -> caixas): a cópia vai junto", () => {
  const w = new World2();
  w.add("fone", "FONE", 50, "spotify", 0.8, -20, true);
  w.add("caixa", "CAIXA", 50, "spotify", 0.8, -20, false);
  const eng = new Engine({ cfg: { apps: { "*": { mode: "off" }, spotify: { mode: "limit", limit: 70, tol: 3, fine: true } } } });
  const t = { now: 1000 };
  run2(eng, w, 2000, t);
  assert.strictEqual(w.fines.get(50).ep, "FONE");
  w.apps.get("fone").on = false; w.apps.get("caixa").on = true;   // a pessoa trocou a saída do Spotify
  run2(eng, w, 2000, t);
  assert.strictEqual(w.fines.get(50).ep, "CAIXA");
  assert.ok(w.fines.get(50).run);
  assert.strictEqual(w.apps.get("caixa").vol, 0.001);
});

test("sessão nova do mesmo app com a cópia já tocando: entra sem calar a música", () => {
  const w = new World2();
  w.add("a", "FONE", 9, "msedge", 0.45, -20, true);
  const eng = new Engine({ cfg: { apps: { "*": { mode: "off" }, msedge: { mode: "limit", limit: 70, tol: 3, fine: true } } } });
  const t = { now: 1000 };
  run2(eng, w, 2000, t);
  // nova aba tocando: o Windows abre a sessão com o volume guardado do programa (0,1%)
  w.add("b", "FONE", 9, "msedge", 0.001, -20, true);
  const start = w.log.length;
  run2(eng, w, 2000, t);
  const later = w.log.slice(start);
  assert.ok(!later.some((c) => c.sid), "sem troca com silêncio: " + JSON.stringify(later));
  assert.ok(Math.abs(w.fines.get(9).gain - 450) < 1, "a cópia continua no volume da pessoa (45%)");
  assert.strictEqual(w.apps.get("b").vol, 0.001);
  // e uma sessão nova que abre num volume normal só é abaixada (sem calar a cópia)
  w.add("c", "FONE", 9, "msedge", 0.45, -20, true);
  const s2 = w.log.length;
  run2(eng, w, 1000, t);
  const l2 = w.log.slice(s2);
  assert.ok(!l2.some((c) => c.sid), "sem troca com silêncio: " + JSON.stringify(l2));
  assert.strictEqual(w.apps.get("c").vol, 0.001);
});
