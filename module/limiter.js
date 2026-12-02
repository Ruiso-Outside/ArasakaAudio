// ARASAKA AUDIO // limitador: decide quanto baixar uma fonte de som (app ou saída) para ela não passar da altura combinada.
// Trabalha em dB "na altura da pessoa": o nível que a fonte teria no volume que a pessoa escolheu (sem o corte do limitador).
//   - nível de curto prazo: média de potência dos picos dos últimos windowMs (uma batida isolada não dispara nada)
//   - envelope: sobe na hora com o nível; segura holdMs; depois desce releaseDbS por segundo (volta suave, sem "bombear")
//   - histerese: só começa a cortar quando passa do limite + tolerância; enquanto corta, segura no limite
//   - silêncio (pausa, troca de música) não conta como "passou": o envelope fica parado até silenceHoldMs
//   - opcional (boost): som baixo por uns segundos sobe devagar até a altura mínima; nunca sobe silêncio nem passa do limite
const SILENCE_DB = -55;

// escala da tela: 0..100 cobre -60..0 dBFS (cada 10 pontos = 6 dB)
const dbToLevel = (db) => (db === -Infinity || Number.isNaN(db) ? 0 : Math.max(0, Math.min(100, ((db + 60) / 60) * 100)));
const levelToDb = (lv) => (Math.max(0, Math.min(100, +lv || 0)) / 100) * 60 - 60;
const linToDb = (x) => (x > 0 ? 20 * Math.log10(x) : -Infinity);
const dbToLin = (db) => (db === -Infinity ? 0 : Math.pow(10, db / 20));

const SPEEDS = {
  rapida: { holdMs: 800, releaseDbS: 6, windowMs: 150 },
  normal: { holdMs: 2000, releaseDbS: 3, windowMs: 300 },
  suave: { holdMs: 4000, releaseDbS: 1.5, windowMs: 500 },
};

class Limiter {
  constructor(opts = {}) { this.configure(opts); this.reset(); }

  // boost: também sobe o som quando ele fica abaixo de floorDb (altura mínima), devagar, até maxBoostDb
  configure({ limitDb = -12, tolDb = 3, speed = "normal", maxCutDb = 30, silenceHoldMs = 4000,
    boost = false, floorDb = -24, maxBoostDb = 12, boostRateDbS = 1.5, boostHoldMs = 2000, boostFallDbS = 3 } = {}) {
    const sp = SPEEDS[speed] || SPEEDS.normal;
    Object.assign(this, { limitDb, tolDb: Math.max(0, tolDb), maxCutDb: Math.max(0, maxCutDb), silenceHoldMs, ...sp,
      boost: !!boost, floorDb: Math.min(floorDb, limitDb), maxBoostDb: Math.max(0, maxBoostDb), boostRateDbS, boostHoldMs, boostFallDbS });
    if (!this.boost) this.boostDb = 0;
    else if (this.boostDb > this.maxBoostDb) this.boostDb = this.maxBoostDb;
  }

  reset() {
    this.gainDb = 0;        // total = subida + corte
    this.cutDb = 0;         // corte rápido (<= 0)
    this.boostDb = 0;       // subida lenta (>= 0)
    this.env = -Infinity;
    this.active = false;
    this.samples = [];      // [t, potência]
    this.heldAt = 0;
    this.last = 0;
    this.silentSince = 0;
    this.quietSince = 0;
    this.levelDb = -Infinity;
  }

  // baseDb: nível medido agora, convertido para o volume da pessoa (sem o nosso ajuste). Devolve o ganho total em dB:
  // negativo quando corta, positivo quando sobe um som baixo (só com boost).
  update(baseDb, now) {
    const dt = this.last ? Math.max(0, Math.min(1000, now - this.last)) / 1000 : 0;
    this.last = now;
    const p = baseDb === -Infinity ? 0 : Math.pow(10, baseDb / 10);
    this.samples.push([now, p]);
    while (this.samples.length && now - this.samples[0][0] > this.windowMs) this.samples.shift();
    const mean = this.samples.reduce((a, s) => a + s[1], 0) / this.samples.length;
    const lv = mean > 0 ? 10 * Math.log10(mean) : -Infinity;
    this.levelDb = lv;

    const silent = lv < SILENCE_DB;
    if (!silent) this.silentSince = 0;
    else if (!this.silentSince) this.silentSince = now;

    if (lv >= this.env) { this.env = lv; this.heldAt = now; }
    else if (now - this.heldAt > this.holdMs && !(silent && now - this.silentSince < this.silenceHoldMs)) {
      this.env = Math.max(lv, this.env - this.releaseDbS * dt);
    }

    // ---------- subida lenta: o som ficou baixo (sem ser silêncio) por boostHoldMs -> sobe boostRateDbS por segundo
    // até a altura mínima, sem passar do aumento máximo nem empurrar o som acima do limite. Ficou alto -> desce.
    if (this.boost) {
      const heard = lv + this.boostDb;
      if (silent) this.quietSince = 0;                      // pausa: não sobe o chiado, segura o que já tinha
      else if (heard < this.floorDb - 1 && !this.active) {
        if (!this.quietSince) this.quietSince = now;
        if (now - this.quietSince > this.boostHoldMs) {
          const room = this.limitDb - this.env;              // espaço até a altura máxima (com o pico recente)
          const next = Math.min(this.maxBoostDb, this.boostDb + this.boostRateDbS * dt);
          if (next <= room) this.boostDb = next;
          else if (room > this.boostDb) this.boostDb = room;
        }
      } else {
        this.quietSince = 0;
        if (heard > this.floorDb + 3 || this.active) this.boostDb = Math.max(0, this.boostDb - this.boostFallDbS * dt);
      }
    }

    // ---------- corte rápido (o limitador de sempre), sobre o som já com a subida
    const over = this.env + this.boostDb - this.limitDb;
    if (!this.active && over > this.tolDb) { this.active = true; this.calmSince = 0; }
    if (this.active) {
      // "calmo": de volta dentro da tolerância. Depois de holdMs calmo, devolve o volume da pessoa aos poucos
      // (sem isso, uma música que já tocava um pouco acima do limite ficaria cortada para sempre depois de um pico)
      if (over > this.tolDb) this.calmSince = 0;
      else if (!this.calmSince) this.calmSince = now;
      const target = Math.max(-this.maxCutDb, Math.min(0, -over));
      if (this.calmSince && now - this.calmSince > this.holdMs) this.cutDb = Math.min(0, Math.max(this.cutDb, target) + this.releaseDbS * dt);
      else this.cutDb = target;
      if (this.cutDb >= 0) { this.active = false; this.cutDb = 0; }
    } else this.cutDb = 0;
    this.gainDb = this.boostDb + this.cutDb;
    return this.gainDb;
  }
}

module.exports = { Limiter, SPEEDS, SILENCE_DB, dbToLevel, levelToDb, linToDb, dbToLin };
