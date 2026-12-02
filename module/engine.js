// ARASAKA AUDIO // motor: recebe as fotos do som (helper do sistema), aplica as regras e devolve os comandos de volume.
// Não fala com o sistema: só calcula. Assim dá para testar sem som de verdade (test/engine.test.js).
//
// Foto (snap): { eps: [{ id, name, def, vol, db, min, max, mute, peak, s: [{ id, pid, exe, name, vol, mute, peak, on }] }] }
// Comandos: { c: "svol", ep, id, v }  volume de uma sessão (0..1)   |   { c: "epdb", ep, db }  volume da saída em dB
//           { c: "fine", ep, pid, ceil, gain, rel } / { c: "unfine", pid }   modo fino de um processo (helper)
// A foto também traz fine: [{ pid, ep, run, cut, in, out, lat, err }] e marca com self a sessão do próprio helper.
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
const FINE_VOL = 0.001;      // modo fino: volume em que o app original fica (-60 dB, inaudível); a cópia é compensada ×1000
const FINE_REL = { rapida: 80, normal: 200, suave: 500 };   // modo fino: quanto tempo para soltar depois do estouro (ms)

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
    this.fineAt = new Map();   // modo fino: processo -> saída onde está a cópia dele (uma por processo)
    this.saved = saved && typeof saved === "object" ? { ...saved } : {};   // volumes a restaurar (de uma execução anterior)
    this.snap = null;
    this.view = { eps: [] };
  }

  configure(cfg) { this.cfg = normCfg(cfg); }

  ruleFor(exe) {
    const r = this.cfg.apps[exe] || this.cfg.apps["*"] || { mode: "off" };
    return { mode: r.mode || "limit", limit: r.limit == null ? 80 : +r.limit, tol: r.tol == null ? 3 : +r.tol, speed: r.speed || "normal", fine: !!r.fine,
      boost: !!r.boost, floor: r.floor == null ? 60 : +r.floor, maxBoost: r.maxBoost == null ? 12 : +r.maxBoost, own: !!this.cfg.apps[exe] };
  }
  outRuleFor(id) {
    const r = this.cfg.outputs[id] || { mode: "off" };
    return { mode: r.mode || "off", limit: r.limit == null ? 85 : +r.limit, tol: r.tol == null ? 3 : +r.tol, speed: r.speed || "normal" };
  }

  // volumes que o Arasaka Audio mudou e que precisam voltar ao da pessoa se ele parar de repente
  touched() {
    const out = {};
    for (const [id, s] of this.sess) if (s.lastSet != null && Math.abs(s.lastSet - s.base) > 0.0005) out["s:" + id] = { ep: s.ep, v: s.base, exe: s.exe, set: +s.lastSet.toFixed(4) };
    for (const [id, o] of this.outs) if (o.lastSet != null && Math.abs(o.lastSet - o.base) > EPS_DB) out["o:" + id] = { db: o.base };
    for (const [k, v] of Object.entries(this.saved)) if (!(k in out) && v && v.exe) out[k] = v;   // apps fechados esperando voltar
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
    for (const pid of this.fineAt.keys()) cmds.push({ c: "unfine", pid });
    this.fineAt.clear();
    for (const g of this.groups.values()) g.fine.clear();
    for (const st of this.sess.values()) { st.lastSet = null; st.held = false; }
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

    // modo fino: a captura é do PROCESSO inteiro, então cada processo tem uma cópia só, tocando na saída onde ele está
    // tocando agora (a saída em uso primeiro). Um app pode ter sessões em várias saídas (ex.: Edge no fone e parado nas
    // caixas); sem isso, cada saída pedia a cópia para si e uma tomava a da outra a cada 3 s (a música perdia pedaços).
    const owner = new Map();
    for (const ep of [...(snap.eps || [])].sort((a, b) => (b.def ? 1 : 0) - (a.def ? 1 : 0)))
      for (const s of ep.s || []) if (!s.self && !/3F1B6C0E-58D2-4E07-9A3D-AA5A0D10F1E0/i.test(s.id) && s.on && !s.mute && s.pid > 0 && !owner.has(s.pid)) owner.set(s.pid, ep.id);
    for (const [pid, epId] of this.fineAt) if (!owner.has(pid)) owner.set(pid, epId);   // pausado: a cópia fica onde está
    const ownerOf = (pid, fallbackEp) => owner.get(pid) || fallbackEp;

    for (const ep of snap.eps || []) {
      liveOuts.add(ep.id);
      // ------------------------------------------------ sessões (apps) desta saída, agrupadas por programa
      const byExe = new Map();
      for (const s of ep.s || []) {
        if (s.self || /3F1B6C0E-58D2-4E07-9A3D-AA5A0D10F1E0/i.test(s.id)) continue;   // a cópia do modo fino (Arasaka Audio)
        liveSess.add(s.id);
        let st = this.sess.get(s.id);
        if (!st) {
          // volume que deixamos e não devolvemos (o Arasaka Audio caiu): pela sessão ou, se o app reiniciou, pelo programa
          // na mesma saída com o volume ainda no valor que tínhamos posto (o Windows guarda o volume por programa)
          let key = "s:" + s.id;
          if (!this.saved[key]) key = Object.keys(this.saved).find((k) => { const v = this.saved[k]; return v && v.exe === s.exe && v.ep === ep.id && v.set != null && Math.abs(s.vol - v.set) < 0.0015; }) || key;
          const sv = this.saved[key];
          st = { base: sv ? sv.v : s.vol, lastSet: null, setAt: 0, exe: s.exe, ep: ep.id, restored: !!sv };
          this.sess.set(s.id, st);
          if (sv) { delete this.saved[key]; if (Math.abs(s.vol - sv.v) > 0.0005) { cmds.push({ c: "svol", ep: ep.id, id: s.id, v: sv.v }); st.lastSet = sv.v; st.setAt = now; } }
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
        // subida (boost): no modo normal só dá para subir até 100% do app; no modo fino a cópia é amplificada de verdade
        const roomDb = !rule.boost ? 0 : rule.fine && on ? rule.maxBoost
          : Math.min(rule.maxBoost, ...list.map(([, st]) => (st.base > 0.0005 ? -linToDb(st.base) : rule.maxBoost)));
        const roomQ = Math.max(0, Math.floor(roomDb * 2) / 2);
        const sig = [rule.limit, rule.tol, rule.speed, this.cfg.maxCut, rule.boost, rule.floor, roomQ].join("/");
        if (!g) { g = { lim: new Limiter(), sig: "", ev: null, fine: new Map(), fineErr: null, failedUntil: 0, fineCut: 0, fineHold: 0 }; this.groups.set(gk, g); }
        if (g.sig !== sig) {
          g.lim.configure({ limitDb: levelToDb(rule.limit), tolDb: rule.tol, speed: rule.speed, maxCutDb: this.cfg.maxCut,
            boost: rule.boost && roomQ > 0, floorDb: levelToDb(rule.floor), maxBoostDb: roomQ });
          g.sig = sig;
        }

        // ---------- modo fino: o som do app passa pelo limitador rápido do helper; o original fica em FINE_VOL
        const fineOf = (pid) => (snap.fine || []).find((f) => f.pid === pid && f.ep === ep.id);
        const pids = [...new Set(list.map(([s]) => s.pid).filter((p) => p > 0 && ownerOf(p, ep.id) === ep.id))];
        let fineWanted = on && rule.fine && now >= g.failedUntil && pids.length > 0;
        let fineReady = false;
        if (fineWanted) {
          const ceil = dbToLin(levelToDb(rule.limit) + rule.tol);
          const rel = FINE_REL[rule.speed] || 200;
          const bmul = dbToLin(Math.round(g.lim.boostDb * 2) / 2);   // subida lenta (passos de 0,5 dB; o helper suaviza)
          fineReady = true;
          for (const pid of pids) {
            const f = fineOf(pid);
            if (f && f.err && !f.run) {          // não deu (Windows antigo, app protegido...): modo normal por 30 s
              g.fineErr = f.err; g.failedUntil = now + 30000; fineWanted = false; fineReady = false;
              break;
            }
            const mine = list.filter(([s]) => s.pid === pid);
            const st = mine[0][1];
            const fs = g.fine.get(pid) || { sig: "", at: 0 };
            g.fine.set(pid, fs);
            this.fineAt.set(pid, ep.id);
            if (!(f && f.run)) {
              // a cópia ainda está abrindo: fica calada (gain 0) e o original continua tocando
              fineReady = false;
              const wsig = "warm/" + ceil.toFixed(4);
              if (fs.sig !== wsig || now - fs.at > 3000) { cmds.push({ c: "fine", ep: ep.id, pid, ceil: +ceil.toFixed(4), gain: 0, rel }); fs.sig = wsig; fs.at = now; }
              continue;
            }
            const gainF = +(st.base / FINE_VOL * bmul).toFixed(2);
            const fsig = [ceil.toFixed(4), gainF, rel].join("/");
            const toHold = mine.filter(([, x]) => !x.held);
            const sib = mine.find(([, x]) => x.held);
            if (toHold.length && sib) {
              // a cópia deste processo já está tocando (outra aba, outro vídeo): a sessão nova só é abaixada, sem calar
              // a cópia (o que já toca não pode ter buraco). Se o Windows já abriu a sessão em 0,1% (volume guardado do
              // programa), ela fica com o volume da pessoa das outras sessões.
              for (const [s, x] of toHold) {
                for (let i = cmds.length - 1; i >= 0; i--) if (cmds[i].c === "svol" && cmds[i].id === s.id) cmds.splice(i, 1);
                if (!x.restored && Math.abs(s.vol - FINE_VOL) < 0.0003) x.base = sib[1].base;
                else if (Math.abs(s.vol - FINE_VOL) >= 0.0003) cmds.push({ c: "svol", ep: ep.id, id: s.id, v: FINE_VOL });
                x.held = true; x.lastSet = FINE_VOL; x.setAt = now;
              }
            }
            if (toHold.length && !sib) {
              // troca o original pela cópia num passo só (o helper cala a cópia até o som abaixado chegar, abaixa o original e compensa)
              for (const [s, x] of toHold) {
                cmds.push({ c: "fine", ep: ep.id, pid, ceil: +ceil.toFixed(4), gain: +(x.base / FINE_VOL * bmul).toFixed(2), rel, sid: s.id, hold: FINE_VOL });
                x.held = true; x.lastSet = FINE_VOL; x.setAt = now;
              }
              fs.sig = fsig; fs.at = now;
            } else if (fs.sig !== fsig || now - fs.at > 3000) {
              cmds.push({ c: "fine", ep: ep.id, pid, ceil: +ceil.toFixed(4), gain: gainF, rel });
              fs.sig = fsig; fs.at = now;
            }
          }
          if (fineWanted) g.fineErr = null;
        }

        // a pessoa mexeu no volume? (diferente do que mandamos, depois do tempo de aplicar)
        const gainNow = dbToLin(g.lim.gainDb);
        for (const [s, st] of list) {
          if (st.lastSet == null) st.base = s.vol;
          else if (Math.abs(s.vol - st.lastSet) > 0.01 && now - st.setAt > USER_GRACE_MS) {
            st.base = st.held ? s.vol : Math.min(1, gainNow > 0 ? s.vol / gainNow : s.vol);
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
        if (on && !fineReady) gain = g.lim.update(baseDb, now);
        else if (on && rule.boost) g.lim.update(baseDb, now);   // modo fino: só a subida lenta vale (os picos ficam com o helper)
        else if (g.lim.active || g.lim.gainDb) g.lim.reset();

        // comandos: volume = volume da pessoa × corte  (modo fino: FINE_VOL, a cópia tratada toca no lugar)
        const k = dbToLin(gain);
        for (const [s, st] of list) {
          if (!fineWanted || !pids.includes(s.pid)) st.held = false;
          const hold = fineReady && st.held;
          if (st.lastSet == null && gain === 0 && !hold) continue;            // nunca mexemos e não há o que cortar
          const want = hold ? FINE_VOL : Math.max(0, Math.min(1, st.base * k));
          const back = !hold && gain === 0;
          const eps = hold ? 0.0002 : back ? 0.0005 : EPS_VOL;               // ao devolver, devolve exato
          const pending = st.lastSet != null && now - st.setAt < USER_GRACE_MS && Math.abs(want - st.lastSet) <= eps;
          if (Math.abs(want - s.vol) > eps && !pending) {
            cmds.push({ c: "svol", ep: ep.id, id: s.id, v: +want.toFixed(4) });
            st.lastSet = want; st.setAt = now;
          } else if (back && Math.abs(s.vol - st.base) <= EPS_VOL && now - st.setAt > USER_GRACE_MS) st.lastSet = null;   // voltou ao da pessoa: larga
        }
        // desliga as cópias só depois de devolver o volume do original (sem buraco no som)
        for (const pid of [...g.fine.keys()]) {
          if (fineWanted && pids.includes(pid)) continue;
          if (this.fineAt.get(pid) === ep.id) { cmds.push({ c: "unfine", pid }); this.fineAt.delete(pid); }
          g.fine.delete(pid);
        }

        // números do modo fino (do helper) e "episódios" para o histórico: um estouro cortado em >= 3 dB
        let fineView = null, cutDb = on && !fineReady ? -g.lim.cutDb : 0, level = heardDb, baseLevelDb = on ? g.lim.levelDb : baseDb, active = g.lim.active;
        if (rule.fine && on) {
          const fs = pids.map(fineOf).filter(Boolean);
          const fcut = Math.max(0, ...fs.map((f) => f.cut || 0));
          fineView = { ready: fineReady, lat: Math.max(0, ...fs.map((f) => f.lat || 0)), err: g.fineErr };
          if (fineReady && !g.readyAt) g.readyAt = now;
          if (!fineReady) g.readyAt = 0;
          if (fineReady) {
            level = linToDb(Math.max(0, ...fs.map((f) => f.out || 0)));
            baseLevelDb = linToDb(Math.max(0, ...fs.map((f) => f.in || 0)));
            // o primeiro segundo é a troca do original pela cópia: não conta como estouro
            if (fcut >= 3 && now - g.readyAt > 1000) { g.fineCut = Math.max(g.fineCut, fcut); g.fineHold = now + 2000; }
            else if (now > g.fineHold) g.fineCut = 0;
            cutDb = fcut; active = fcut >= 0.5;
          }
        }
        const epGain = fineReady ? -g.fineCut : on ? g.lim.cutDb : 0;   // o histórico registra cortes, não subidas

        const name = list[0][0].name;
        this.episode(g, epGain, now, events, { scope: "app", ep: ep.id, epName: ep.name, key: exe, exe, name, base: list[0][1].base, fine: fineReady });
        apps.push({
          exe, name, on: list.some(([s]) => s.on && !s.mute), muted: list.every(([s]) => s.mute), sys: exe === "#system",
          level: Math.round(dbToLevel(level)), baseLevel: Math.round(dbToLevel(baseLevelDb)),
          vol: +(fineReady ? list[0][1].base : list[0][0].vol).toFixed(3), base: +list[0][1].base.toFixed(3), cutDb: +cutDb.toFixed(1), active, rule, fine: fineView,
          boostDb: +(on && rule.boost ? g.lim.boostDb : 0).toFixed(1), noRoom: !!(on && rule.boost && !rule.fine && roomQ < 1),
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
    // app fechou com o volume ainda mexido por nós (corte ou 0,1% do modo fino): o Windows guarda esse volume para a
    // próxima vez que ele abrir. Lembra o volume da pessoa para devolver quando ele voltar.
    for (const [id, st] of [...this.sess]) if (!liveSess.has(id)) {
      if (st.lastSet != null && Math.abs(st.lastSet - st.base) > 0.0005) this.saved["x:" + st.ep + "|" + st.exe] = { ep: st.ep, v: +st.base.toFixed(4), exe: st.exe, set: +st.lastSet.toFixed(4) };
      this.sess.delete(id);
    }
    for (const [k, g] of [...this.groups]) if (!liveGroups.has(k)) {
      const epId = k.slice(0, k.lastIndexOf("|"));
      for (const pid of g.fine.keys()) if (this.fineAt.get(pid) === epId) { cmds.push({ c: "unfine", pid }); this.fineAt.delete(pid); }
      this.closeEpisode(g, now, events); this.groups.delete(k);
    }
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
