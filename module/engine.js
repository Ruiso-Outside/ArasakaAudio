// ARASAKA AUDIO // motor: recebe as fotos do som (helper do sistema), aplica as regras e devolve os comandos de volume.
// Não fala com o sistema: só calcula. Assim dá para testar sem som de verdade (test/engine.test.js).
//
// Foto (snap): { eps: [{ id, name, def, vol, db, min, max, mute, peak, s: [{ id, pid, exe, name, vol, mute, peak, on }] }] }
// Comandos: { c: "svol", ep, id, v }  volume de uma sessão (0..1)   |   { c: "epdb", ep, db }  volume da saída em dB
// Eventos: { type: "start" | "update" | "end", scope: "app" | "output", ep, epName, key, exe, name, cutDb, base, at, ms }
const { Limiter, levelToDb, dbToLevel, linToDb, dbToLin } = require("./limiter");

const DEFAULTS = {
  enabled: true,
  apps: { "*": { mode: "limit", limit: 80, tol: 3, speed: "normal" } },
  outputs: {},          // por saída: { mode: "limit" | "off", limit, tol, speed }
  maxCut: 30,           // nunca baixa mais que isso (dB)
};
const USER_GRACE_MS = 400;   // depois de mudarmos um volume, quanto esperar antes de achar que foi a pessoa que mexeu
const EPS_VOL = 0.004;       // diferença mínima para mandar um volume novo (sessão, 0..1)
const EPS_DB = 0.25;         // idem, saída (dB)

function normCfg(c) {
  const cfg = { ...DEFAULTS, ...(c || {}) };
  cfg.apps = { ...DEFAULTS.apps, ...(c && c.apps) };
  cfg.outputs = { ...(c && c.outputs) };
  return cfg;
}

class Engine {
  // opts.sessionPost: o medidor da sessão já vem com o volume do app aplicado (Windows 10/11: não, mede antes; test/real/probe.js)
  // opts.outputPost: o medidor da saída já vem com o volume da saída aplicado (Windows: não; mede a mistura dos apps)
  constructor({ cfg, saved, sessionPost = false, outputPost = false } = {}) {
    this.cfg = normCfg(cfg);
    this.sessionPost = sessionPost;
    this.outputPost = outputPost;
    this.sess = new Map();     // id da sessão -> { base, lastSet, setAt, exe, ep }
    this.groups = new Map();   // ep|exe -> { lim, ruleSig, ev }
    this.outs = new Map();     // id da saída -> { base, lastSet, setAt, lim, ruleSig, ev }
    this.saved = saved && typeof saved === "object" ? { ...saved } : {};   // volumes a restaurar (de uma execução anterior)
    this.snap = null;
    this.view = { eps: [] };
  }

  configure(cfg) { this.cfg = normCfg(cfg); }

  ruleFor(exe) {
    const r = this.cfg.apps[exe] || this.cfg.apps["*"] || { mode: "off" };
    return { mode: r.mode || "limit", limit: r.limit == null ? 80 : +r.limit, tol: r.tol == null ? 3 : +r.tol, speed: r.speed || "normal", own: !!this.cfg.apps[exe] };
  }
  outRuleFor(id) {
    const r = this.cfg.outputs[id] || { mode: "off" };
    return { mode: r.mode || "off", limit: r.limit == null ? 85 : +r.limit, tol: r.tol == null ? 3 : +r.tol, speed: r.speed || "normal" };
  }

  // volumes que o Arasaka Audio mudou e que precisam voltar ao da pessoa se ele parar de repente
  touched() {
    const out = {};
    for (const [id, s] of this.sess) if (s.lastSet != null && Math.abs(s.lastSet - s.base) > EPS_VOL) out["s:" + id] = { ep: s.ep, v: s.base };
    for (const [id, o] of this.outs) if (o.lastSet != null && Math.abs(o.lastSet - o.base) > EPS_DB) out["o:" + id] = { db: o.base };
    return out;
  }

  // devolve tudo ao volume da pessoa (ao desligar, ao fechar)
  restoreAll() {
    const cmds = [];
    if (!this.snap) return cmds;
    for (const ep of this.snap.eps) {
      const o = this.outs.get(ep.id);
      if (o && o.lastSet != null && Math.abs(ep.db - o.base) > EPS_DB) cmds.push({ c: "epdb", ep: ep.id, db: o.base });
      for (const s of ep.s) {
        const st = this.sess.get(s.id);
        if (st && st.lastSet != null && Math.abs(s.vol - st.base) > EPS_VOL) cmds.push({ c: "svol", ep: ep.id, id: s.id, v: st.base });
      }
    }
    for (const st of this.sess.values()) { st.lastSet = null; }
    for (const o of this.outs.values()) { o.lastSet = null; }
    for (const g of this.groups.values()) g.lim.reset();
    for (const o of this.outs.values()) o.lim && o.lim.reset();
    return cmds;
  }

  tick(snap, now) {
    const cmds = [], events = [];
    this.snap = snap;
    const view = { enabled: !!this.cfg.enabled, eps: [] };
    const liveSess = new Set(), liveGroups = new Set(), liveOuts = new Set();

    for (const ep of snap.eps || []) {
      liveOuts.add(ep.id);
      // ------------------------------------------------ sessões (apps) desta saída, agrupadas por programa
      const byExe = new Map();
      for (const s of ep.s || []) {
        liveSess.add(s.id);
        let st = this.sess.get(s.id);
        if (!st) {
          const sv = this.saved["s:" + s.id];
          st = { base: sv ? sv.v : s.vol, lastSet: null, setAt: 0, exe: s.exe, ep: ep.id };
          this.sess.set(s.id, st);
          if (sv) { delete this.saved["s:" + s.id]; if (Math.abs(s.vol - sv.v) > EPS_VOL) { cmds.push({ c: "svol", ep: ep.id, id: s.id, v: sv.v }); st.lastSet = sv.v; st.setAt = now; } }
        }
        if (!byExe.has(s.exe)) byExe.set(s.exe, []);
        byExe.get(s.exe).push([s, st]);
      }

      const apps = [];
      for (const [exe, list] of byExe) {
        const gk = ep.id + "|" + exe;
        liveGroups.add(gk);
        const rule = this.ruleFor(exe);
        const on = this.cfg.enabled && rule.mode === "limit";
        let g = this.groups.get(gk);
        const sig = [rule.limit, rule.tol, rule.speed, this.cfg.maxCut].join("/");
        if (!g) { g = { lim: new Limiter(), sig: "", ev: null }; this.groups.set(gk, g); }
        if (g.sig !== sig) { g.lim.configure({ limitDb: levelToDb(rule.limit), tolDb: rule.tol, speed: rule.speed, maxCutDb: this.cfg.maxCut }); g.sig = sig; }

        // a pessoa mexeu no volume? (diferente do que mandamos, depois do tempo de aplicar)
        const gainNow = dbToLin(g.lim.gainDb);
        for (const [s, st] of list) {
          if (st.lastSet == null) st.base = s.vol;
          else if (Math.abs(s.vol - st.lastSet) > 0.01 && now - st.setAt > USER_GRACE_MS) {
            st.base = Math.min(1, gainNow > 0 ? s.vol / gainNow : s.vol);
            st.lastSet = s.vol; st.setAt = now;
          }
        }

        // nível do grupo "na altura da pessoa": o mais alto entre as sessões que estão tocando
        let baseDb = -Infinity, heardDb = -Infinity;
        for (const [s, st] of list) {
          if (s.mute || !s.on) continue;
          const pk = linToDb(s.peak);
          const heard = this.sessionPost ? pk : pk + linToDb(s.vol);
          const b = this.sessionPost ? (s.vol > 0.0005 ? pk - linToDb(s.vol) + linToDb(st.base) : -Infinity) : pk + linToDb(st.base);
          baseDb = Math.max(baseDb, b); heardDb = Math.max(heardDb, heard);
        }

        let gain = 0;
        if (on) {
          gain = g.lim.update(baseDb, now);
        } else if (g.lim.active || g.lim.gainDb) g.lim.reset();

        // comandos: volume = volume da pessoa × corte
        const k = dbToLin(gain);
        for (const [s, st] of list) {
          if (st.lastSet == null && gain === 0) continue;            // nunca mexemos e não há o que cortar
          const want = Math.max(0, Math.min(1, st.base * k));
          const pending = st.lastSet != null && now - st.setAt < USER_GRACE_MS && Math.abs(want - st.lastSet) <= EPS_VOL;
          if (Math.abs(want - s.vol) > (gain === 0 ? 0.0005 : EPS_VOL) && !pending) {   // ao devolver, devolve exato
            cmds.push({ c: "svol", ep: ep.id, id: s.id, v: +want.toFixed(4) });
            st.lastSet = want; st.setAt = now;
          } else if (gain === 0 && Math.abs(s.vol - st.base) <= EPS_VOL && now - st.setAt > USER_GRACE_MS) st.lastSet = null;   // voltou ao da pessoa: larga
        }

        const name = list[0][0].name;
        this.episode(g, gain, now, events, { scope: "app", ep: ep.id, epName: ep.name, key: exe, exe, name, base: list[0][1].base });
        apps.push({
          exe, name, on: list.some(([s]) => s.on && !s.mute), muted: list.every(([s]) => s.mute), sys: exe === "#system",
          level: Math.round(dbToLevel(heardDb)), baseLevel: Math.round(dbToLevel(on ? g.lim.levelDb : baseDb)),
          vol: +list[0][0].vol.toFixed(3), base: +list[0][1].base.toFixed(3), cutDb: +(-gain).toFixed(1), active: g.lim.active, rule,
        });
      }

      // ------------------------------------------------ a saída inteira (caixas, fone, HDMI)
      const orule = this.outRuleFor(ep.id);
      const oon = this.cfg.enabled && orule.mode === "limit";
      let o = this.outs.get(ep.id);
      if (!o) {
        const sv = this.saved["o:" + ep.id];
        o = { base: sv ? sv.db : ep.db, lastSet: null, setAt: 0, lim: new Limiter(), sig: "", ev: null };
        this.outs.set(ep.id, o);
        if (sv) { delete this.saved["o:" + ep.id]; if (Math.abs(ep.db - sv.db) > EPS_DB) { cmds.push({ c: "epdb", ep: ep.id, db: sv.db }); o.lastSet = sv.db; o.setAt = now; } }
      }
      const osig = [orule.limit, orule.tol, orule.speed, this.cfg.maxCut].join("/");
      if (o.sig !== osig) { o.lim.configure({ limitDb: levelToDb(orule.limit), tolDb: orule.tol, speed: orule.speed, maxCutDb: this.cfg.maxCut }); o.sig = osig; }
      if (o.lastSet == null) o.base = ep.db;
      else if (Math.abs(ep.db - o.lastSet) > 0.6 && now - o.setAt > USER_GRACE_MS) { o.base = Math.min(ep.max, ep.db - o.lim.gainDb); o.lastSet = ep.db; o.setAt = now; }
      const pk = ep.mute ? -Infinity : linToDb(ep.peak);
      // nível que se ouve: medidor + volume da saída (quando o medidor vem antes do volume)
      const oHeard = this.outputPost ? pk : pk + ep.db;
      const oBase = this.outputPost ? pk - ep.db + o.base : pk + o.base;
      let og = 0;
      if (oon) og = o.lim.update(oBase, now);
      else if (o.lim.active || o.lim.gainDb) o.lim.reset();
      const wantDb = Math.max(ep.min, Math.min(ep.max, o.base + og));
      if (!(o.lastSet == null && og === 0)) {
        const pending = o.lastSet != null && now - o.setAt < USER_GRACE_MS && Math.abs(wantDb - o.lastSet) <= EPS_DB;
        if (Math.abs(wantDb - ep.db) > (og === 0 ? 0.01 : EPS_DB) && !pending) {
          cmds.push({ c: "epdb", ep: ep.id, db: +wantDb.toFixed(2) });
          o.lastSet = wantDb; o.setAt = now;
        } else if (og === 0 && Math.abs(ep.db - o.base) <= EPS_DB && now - o.setAt > USER_GRACE_MS) o.lastSet = null;
      }
      this.episode(o, og, now, events, { scope: "output", ep: ep.id, epName: ep.name, key: ep.id, exe: null, name: ep.name, base: o.base });

      apps.sort((a, b) => (b.on - a.on) || (b.level - a.level) || a.name.localeCompare(b.name));
      view.eps.push({
        id: ep.id, name: ep.name, def: !!ep.def, mute: !!ep.mute, vol: +ep.vol.toFixed(3), db: +ep.db.toFixed(1),
        level: Math.round(dbToLevel(oHeard)), cutDb: +(-og).toFixed(1), active: o.lim.active, rule: orule, apps,
      });
    }

    // sessões e saídas que sumiram
    for (const id of [...this.sess.keys()]) if (!liveSess.has(id)) this.sess.delete(id);
    for (const [k, g] of [...this.groups]) if (!liveGroups.has(k)) { this.closeEpisode(g, now, events); this.groups.delete(k); }
    for (const [k, o] of [...this.outs]) if (!liveOuts.has(k)) { this.closeEpisode(o, now, events); this.outs.delete(k); }

    view.eps.sort((a, b) => (b.def - a.def) || a.name.localeCompare(b.name));
    this.view = view;
    return { cmds, events };
  }

  // um "episódio" é cada vez que uma fonte passou do limite: começa ao cortar, termina quando volta ao volume da pessoa
  episode(g, gain, now, events, info) {
    if (gain < -0.05 && !g.ev) {
      g.ev = { ...info, at: now, cutDb: -gain };
      events.push({ type: "start", ...g.ev });
    } else if (g.ev && gain < -0.05) {
      if (-gain > g.ev.cutDb) g.ev.cutDb = -gain;
      if (g.ev.cutDb >= (g.ev.told || 0) + 1) { g.ev.told = g.ev.cutDb; events.push({ type: "update", ...g.ev }); }   // o corte aumentou
    } else if (g.ev) this.closeEpisode(g, now, events);
  }
  closeEpisode(g, now, events) {
    if (!g.ev) return;
    events.push({ type: "end", ...g.ev, cutDb: +g.ev.cutDb.toFixed(1), ms: now - g.ev.at });
    g.ev = null;
  }
}

module.exports = { Engine, DEFAULTS, normCfg };
