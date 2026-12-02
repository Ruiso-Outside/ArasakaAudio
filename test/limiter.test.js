// Testes do limitador (sem som de verdade): npm test
const test = require("node:test");
const assert = require("node:assert");
const { Limiter, dbToLevel, levelToDb } = require("../module/limiter");

const TICK = 50;
// roda o limitador com um nível (dB na altura da pessoa) por tique; devolve os ganhos
function run(lim, levels, t0 = 1000) {
  const gains = [];
  let t = t0;
  for (const db of levels) { gains.push(lim.update(db, t)); t += TICK; }
  return { gains, t };
}
const repeat = (db, ms) => Array(Math.round(ms / TICK)).fill(db);

test("escala 0..100 <-> dB", () => {
  assert.strictEqual(dbToLevel(0), 100);
  assert.strictEqual(dbToLevel(-60), 0);
  assert.strictEqual(dbToLevel(-Infinity), 0);
  assert.strictEqual(levelToDb(80), -12);
  assert.ok(Math.abs(dbToLevel(levelToDb(37)) - 37) < 1e-9);
});

test("abaixo do limite: não mexe", () => {
  const lim = new Limiter({ limitDb: -12, tolDb: 3 });
  const { gains } = run(lim, repeat(-20, 5000));
  assert.ok(gains.every((g) => g === 0));
  assert.strictEqual(lim.active, false);
});

test("dentro da tolerância: não mexe (histerese)", () => {
  const lim = new Limiter({ limitDb: -12, tolDb: 3 });
  const { gains } = run(lim, repeat(-10, 5000));      // 2 dB acima, tolerância 3
  assert.ok(gains.every((g) => g === 0));
});

test("estourou: baixa até a altura combinada, rápido", () => {
  const lim = new Limiter({ limitDb: -12, tolDb: 3, speed: "normal" });
  run(lim, repeat(-20, 2000));
  const { gains } = run(lim, repeat(-2, 1000), 3000);  // 10 dB acima
  // a janela de 300 ms enche e o corte chega a 10 dB em menos de meio segundo
  const firstFull = gains.findIndex((g) => g <= -9.9);
  assert.ok(firstFull >= 0 && firstFull * TICK <= 450, "cortou em " + firstFull * TICK + " ms");
  assert.ok(Math.abs(gains.at(-1) + 10) < 0.01);
  assert.strictEqual(lim.active, true);
  // nível ouvido = nível + ganho = limite
  assert.ok(Math.abs(-2 + gains.at(-1) - -12) < 0.01);
});

test("uma batida isolada não dispara (média curta)", () => {
  const lim = new Limiter({ limitDb: -12, tolDb: 3, speed: "normal" });
  const lv = [...repeat(-24, 1000), -6, ...repeat(-24, 1000)];   // um pico de 50 ms
  const { gains } = run(lim, lv);
  assert.ok(gains.every((g) => g === 0), "min " + Math.min(...gains));
});

test("pico passou: segura, depois volta suave e sem bombear", () => {
  const lim = new Limiter({ limitDb: -12, tolDb: 3, speed: "normal" }); // hold 2 s, 3 dB/s
  run(lim, repeat(-2, 2000));
  const { gains } = run(lim, repeat(-14, 8000), 3000);
  // segura uns 2 s no corte cheio (a janela de 300 ms ainda tem o som alto no começo)
  const holdEnd = gains.findIndex((g) => g > -9.9);
  assert.ok(holdEnd * TICK >= 2000 && holdEnd * TICK <= 2500, "segurou " + holdEnd * TICK + " ms");
  // depois sobe: nunca desce de novo, e no máximo 3 dB/s
  let changes = 0;
  for (let i = holdEnd + 1; i < gains.length; i++) {
    assert.ok(gains[i] >= gains[i - 1] - 1e-9, "desceu de novo em " + i);
    assert.ok(gains[i] - gains[i - 1] <= 3 * TICK / 1000 + 1e-9);
    if (gains[i] !== gains[i - 1]) changes++;
  }
  assert.ok(changes > 10, "subida gradual");
  assert.strictEqual(gains.at(-1), 0);
  assert.strictEqual(lim.active, false);
});

test("música no limite com picos: corte estável (sem vai-e-volta)", () => {
  const lim = new Limiter({ limitDb: -12, tolDb: 3, speed: "normal" });
  const lv = [];
  for (let i = 0; i < 400; i++) lv.push(-4 + (i % 8 === 0 ? 2 : 0) - (i % 3));   // batida irregular em volta de -5 dB
  const { gains } = run(lim, lv);
  const tail = gains.slice(160);   // depois do ajuste inicial (segura 2 s e acomoda)
  const min = Math.min(...tail), max = Math.max(...tail);
  assert.ok(max - min < 2.5, `variação ${min}..${max}`);
});

test("pausa (silêncio) não solta o corte na hora", () => {
  const lim = new Limiter({ limitDb: -12, tolDb: 3, speed: "rapida" });   // hold 0,8 s
  run(lim, repeat(-2, 2000));
  const { gains } = run(lim, repeat(-Infinity, 3000), 3000);
  assert.ok(gains.at(-1) <= -9.9, "manteve o corte na pausa: " + gains.at(-1));
  const after = run(lim, repeat(-Infinity, 6000), 6000);
  assert.strictEqual(after.gains.at(-1), 0, "solta depois de um silêncio longo");
});

test("corte máximo respeitado", () => {
  const lim = new Limiter({ limitDb: -40, tolDb: 1, maxCutDb: 12 });
  const { gains } = run(lim, repeat(0, 1000));
  assert.strictEqual(Math.min(...gains), -12);
});

test("velocidades: rápida volta antes da suave", () => {
  const back = (speed) => {
    const lim = new Limiter({ limitDb: -12, tolDb: 3, speed });
    run(lim, repeat(-2, 2000));
    const { gains } = run(lim, repeat(-30, 20000), 3000);
    return gains.findIndex((g) => g === 0) * TICK;
  };
  assert.ok(back("rapida") < back("normal"));
  assert.ok(back("normal") < back("suave"));
});
