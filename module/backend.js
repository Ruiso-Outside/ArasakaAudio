// ARASAKA AUDIO // motor do módulo na Arasaka Central: segura o volume dos apps e das saídas na altura combinada.
//   helper (win/helper.ps1 + AudioHelper.cs)  lê os medidores e muda os volumes do Windows (sem administrador)
//   engine.js                                  decide quanto baixar e quando devolver (limiter.js)
//   aqui                                       regras, histórico, avisos, atalho, guardar e restaurar volumes
// A tela (web/) fala com este motor por piphin.invoke e recebe o som ao vivo pelo evento "live".
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const readline = require("readline");
const { Engine, normCfg } = require("./engine");

const RATE_MS = 50;              // tique do helper
const LIVE_EVERY = 2;            // a tela recebe 1 de cada 2 fotos (10 por segundo)
const HISTORY_MAX = 400;
const NOTIFY_MIN_CUT = 6;        // só avisa quando o corte foi de verdade (dB)
const NOTIFY_GAP_MS = 10 * 60 * 1000;   // no máximo um aviso por app a cada 10 min
const HOTKEY_DEFAULT = "CommandOrControl+Alt+L";
// avisos desligados por padrão: o módulo é para dar praticidade, não para apitar (a pessoa liga em Ajustes se quiser)
const PREFS_DEFAULT = { notify: false, background: true, hotkey: HOTKEY_DEFAULT, v: 2 };

function readJson(file, dflt) { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return dflt; } }
function writeJson(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + ".tmp", JSON.stringify(data));
    fs.renameSync(file + ".tmp", file);
  } catch { /* disco cheio ou sem permissão: segue sem salvar */ }
}

exports.activate = (ctx) => {
  const F = { cfg: path.join(ctx.dataDir, "config.json"), hist: path.join(ctx.dataDir, "history.json"), touched: path.join(ctx.dataDir, "restore.json") };
  const saved = readJson(F.cfg, {});
  let cfg = normCfg(saved.cfg);
  let prefs = { ...PREFS_DEFAULT, ...(saved.prefs || {}) };
  // 1.1.1: quem veio das versões com aviso ligado de fábrica passa a ficar sem avisos (uma vez só)
  const migrated = !(saved.prefs && saved.prefs.v >= 2);
  if (migrated) { prefs.notify = false; prefs.v = 2; }
  let history = readJson(F.hist, []);
  if (!Array.isArray(history)) history = [];
  const engine = new Engine({ cfg, saved: readJson(F.touched, {}) });

  const log = (...a) => ctx.log && ctx.log(...a);
  const T = (s, ...v) => { const r = ctx.t ? ctx.t(s, ...v) : s; return /\{\d+\}/.test(r) ? r.replace(/\{(\d+)\}/g, (all, n) => (v[n] == null ? all : v[n])) : r; };
  const status = { state: process.platform === "win32" ? "starting" : "unsupported", error: null, since: Date.now() };
  const saveCfg = () => writeJson(F.cfg, { cfg, prefs });
  let histTimer = null;
  const saveHist = () => { if (!histTimer) histTimer = setTimeout(() => { histTimer = null; writeJson(F.hist, history); }, 1500); };
  let touchedSig = "";
  const saveTouched = () => {
    const t = engine.touched(), sig = JSON.stringify(t);
    if (sig !== touchedSig) { touchedSig = sig; writeJson(F.touched, t); }
  };

  // ------------------------------------------------------------------ helper do Windows
  let proc = null, restarts = 0, nsnap = 0, stopping = false, restartTimer = null;
  const recent = new Map();   // chave -> [[t, nível na altura da pessoa]] dos últimos 6 s (para "usar a altura de agora")

  function send(o) { if (proc && proc.stdin.writable) proc.stdin.write(JSON.stringify(o) + "\n"); }

  function startHelper() {
    if (process.platform !== "win32" || stopping) return;
    const ps = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const script = path.join(ctx.dir || __dirname, "win", "helper.ps1");
    status.state = "starting";
    const p = spawn(ps, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Rate", String(RATE_MS)], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    proc = p;
    let errText = "";
    p.stderr.on("data", (d) => { errText = (errText + d).slice(-2000); });
    p.on("error", (e) => { status.state = "error"; status.error = e.message; log("helper", e.message); });
    readline.createInterface({ input: p.stdout }).on("line", (line) => {
      let m;
      try { m = JSON.parse(line); } catch { return; }
      if (m.t === "snap") onSnap(m);
      else if (m.t === "err") log("helper:", m.msg);
    });
    p.on("exit", (code) => {
      if (proc === p) proc = null;
      if (stopping) return;
      status.state = "error";
      status.error = errText.trim().split("\n").slice(-3).join(" ").slice(0, 300) || `o leitor de som parou (código ${code})`;
      log("helper saiu", code, errText);
      ctx.emit("status", status);
      // tenta de novo, cada vez esperando mais (2 s, 4 s ... até 1 min)
      const wait = Math.min(60000, 2000 * Math.pow(2, Math.min(5, restarts++)));
      restartTimer = setTimeout(startHelper, wait);
    });
  }

  function onSnap(snap) {
    if (status.state !== "running") { status.state = "running"; status.error = null; status.since = Date.now(); restarts = 0; ctx.emit("status", status); }
    const now = Date.now();
    const { cmds, events } = engine.tick(snap, now);
    for (const c of cmds) send(c);
    if (cmds.length || nsnap % 20 === 0) saveTouched();   // inclui apps que fecharam com o volume mexido
    for (const e of events) onEvent(e);
    // alturas recentes para calibrar
    for (const ep of engine.view.eps) {
      remember("o:" + ep.id, now, ep.level - 0);   // a saída: nível que se ouve com o volume atual
      for (const a of ep.apps) if (a.on) remember("a:" + a.exe, now, a.baseLevel);
    }
    if (++nsnap % LIVE_EVERY === 0) ctx.emit("live", engine.view);
  }

  function remember(key, now, level) {
    let arr = recent.get(key);
    if (!arr) recent.set(key, (arr = []));
    arr.push([now, level]);
    while (arr.length && now - arr[0][0] > 6000) arr.shift();
  }

  // ------------------------------------------------------------------ histórico e avisos
  const lastNotice = new Map();
  function onEvent(e) {
    if (e.type === "start") {
      history.unshift({ id: e.at + ":" + e.key, at: e.at, scope: e.scope, key: e.key, exe: e.exe, name: e.name, ep: e.ep, epName: e.epName, cutDb: +e.cutDb.toFixed(1), ms: null, base: e.base, fine: !!e.fine });
      if (history.length > HISTORY_MAX) history.length = HISTORY_MAX;
      saveHist();
      ctx.emit("history", history.slice(0, 1));
    } else {
      const h = history.find((x) => x.id === e.at + ":" + e.key);
      if (h) { h.cutDb = +e.cutDb.toFixed(1); if (e.type === "end") h.ms = e.ms; saveHist(); ctx.emit("history", [h]); }
      // aviso discreto: uma vez por episódio, quando o corte passa de 6 dB, e no máximo um por fonte a cada 10 min
      if (e.type === "update" && h && !h.told && prefs.notify && e.cutDb >= NOTIFY_MIN_CUT && Date.now() - (lastNotice.get(e.key) || 0) > NOTIFY_GAP_MS) {
        h.told = true;
        lastNotice.set(e.key, Date.now());
        const who = e.scope === "output" ? T("A saída {0}", e.name) : e.name;
        ctx.host.notify("Arasaka Audio", e.fine
          ? T("{0} estourou: cortei só o pico ({1} dB), o resto do som seguiu igual.", who, e.cutDb.toFixed(0))
          : T("{0} estourou: baixei {1} dB. O volume volta sozinho quando passar.", who, e.cutDb.toFixed(0))).catch(() => {});
      }
    }
  }

  // ------------------------------------------------------------------ ligar/desligar, atalho, segundo plano
  function apply(newCfg) {
    const wasOn = cfg.enabled;
    cfg = normCfg(newCfg);
    if (wasOn && !cfg.enabled) { for (const c of engine.restoreAll()) send(c); }
    engine.configure(cfg);
    saveCfg();
    keepAlive();
    ctx.emit("cfg", cfg);
    setTimeout(saveTouched, 1000);
  }
  function keepAlive() {
    if (!ctx.host.keepAlive) return;
    ctx.host.keepAlive(!!(prefs.background && cfg.enabled && process.platform === "win32"), "Arasaka Audio cuidando do volume").catch(() => {});
  }
  let hotkey = null;
  async function bindHotkey() {
    if (!ctx.host.registerHotkey) return false;
    if (hotkey) { await ctx.host.unregisterHotkey(hotkey).catch(() => {}); hotkey = null; }
    if (!prefs.hotkey) return true;
    const ok = await ctx.host.registerHotkey(prefs.hotkey).catch(() => false);
    if (ok) hotkey = prefs.hotkey;
    return ok;
  }
  function toggle(on) {
    const next = on == null ? !cfg.enabled : !!on;
    apply({ ...cfg, enabled: next });
    return next;
  }
  if (ctx.host.on) ctx.host.on("hotkey", (acc) => {
    if (acc !== hotkey) return;
    const on = toggle();
    if (prefs.notify) ctx.host.notify("Arasaka Audio", on ? T("Ligado: o volume volta a ser vigiado.") : T("Desligado: os volumes voltaram ao que você deixou.")).catch(() => {});
  });

  // ------------------------------------------------------------------ canais da tela
  const cleanRule = (r) => {
    if (!r || typeof r !== "object") return null;
    const mode = ["limit", "ignore", "off"].includes(r.mode) ? r.mode : "limit";
    const num = (v, lo, hi, d) => (Number.isFinite(+v) ? Math.max(lo, Math.min(hi, +v)) : d);
    const out = { mode, limit: num(r.limit, 5, 100, 80), tol: num(r.tol, 0, 12, 3), speed: ["rapida", "normal", "suave"].includes(r.speed) ? r.speed : "normal" };
    if (r.fine) out.fine = true;   // modo fino (só para apps)
    if (r.boost) {                 // subir quando o som ficar baixo: altura mínima (abaixo da máxima) e aumento máximo em dB
      out.boost = true;
      out.floor = Math.min(out.limit, num(r.floor, 5, 100, Math.max(5, out.limit - 20)));
      out.maxBoost = num(r.maxBoost, 1, 24, 12);
    }
    return out;
  };
  const validExe = (k) => typeof k === "string" && (k === "*" || /^[#\w .()+-]{1,80}$/i.test(k));

  ctx.handle("state", () => ({ cfg, prefs, status, view: engine.view, history: history.slice(0, 200), platform: process.platform, hotkeyOk: !!hotkey || !prefs.hotkey }));
  ctx.handle("toggle", (on) => toggle(on));
  ctx.handle("setApp", (exe, rule) => {
    if (!validExe(exe)) throw new Error("app inválido");
    const apps = { ...cfg.apps };
    const r = cleanRule(rule);
    if (r && exe !== "*") apps[exe] = r; else if (r) apps["*"] = r; else if (exe !== "*") delete apps[exe];
    apply({ ...cfg, apps });
    return cfg;
  });
  // liga/desliga o modo fino de um app (cria a regra própria a partir da regra geral, se ainda não houver)
  ctx.handle("setFine", (exe, on) => {
    if (!validExe(exe) || exe === "*") throw new Error("app inválido");
    const base = cfg.apps[exe] || { ...(cfg.apps["*"] || {}), mode: "limit" };
    const r = cleanRule({ ...base, mode: "limit", fine: !!on });   // modo fino sempre limita
    apply({ ...cfg, apps: { ...cfg.apps, [exe]: r } });
    return cfg;
  });
  ctx.handle("setOutput", (id, rule) => {
    if (typeof id !== "string" || id.length > 300) throw new Error("saída inválida");
    const outputs = { ...cfg.outputs };
    const r = cleanRule(rule);
    if (r) outputs[id] = r; else delete outputs[id];
    apply({ ...cfg, outputs });
    return cfg;
  });
  ctx.handle("setMaxCut", (db) => { apply({ ...cfg, maxCut: Math.max(3, Math.min(40, +db || 30)) }); return cfg; });
  // "a altura de agora é a certa": o nível mais alto dos últimos segundos vira o limite
  ctx.handle("measure", (scope, key) => {
    // sem app (regra geral): junta todos os apps que tocaram nos últimos segundos
    const arrs = scope === "output" ? [recent.get("o:" + key)] : key ? [recent.get("a:" + key)] : [...recent].filter(([k]) => k.startsWith("a:")).map(([, v]) => v);
    const lv = arrs.filter(Boolean).flat().map((x) => x[1]).filter((x) => x > 0).sort((a, b) => a - b);
    if (lv.length < 10) return null;    // pouco som para medir
    return Math.round(lv[Math.floor(lv.length * 0.95)]);
  });
  ctx.handle("setPrefs", async (p) => {
    const next = { ...prefs };
    if (p && "notify" in p) next.notify = !!p.notify;
    if (p && "background" in p) next.background = !!p.background;
    if (p && "hotkey" in p) next.hotkey = typeof p.hotkey === "string" ? p.hotkey.slice(0, 60) : "";
    const hkChanged = next.hotkey !== prefs.hotkey;
    prefs = next;
    saveCfg();
    keepAlive();
    const ok = hkChanged ? await bindHotkey() : true;
    return { prefs, hotkeyOk: ok };
  });
  ctx.handle("clearHistory", () => { history = []; saveHist(); return true; });
  ctx.handle("restart", () => { restarts = 0; if (proc) proc.kill(); else { clearTimeout(restartTimer); startHelper(); } return true; });

  // ferramentas para a IA da Central
  ctx.handle("tool:audio_status", () => ({
    ligado: cfg.enabled, situacao: status.state,
    saidas: engine.view.eps.map((e) => ({ nome: e.name, padrao: e.def, altura: e.level, corte_db: e.cutDb, limite_geral: e.rule.mode === "limit" ? e.rule.limit : null,
      apps: e.apps.filter((a) => a.on).map((a) => ({ app: a.name, altura: a.level, corte_db: a.cutDb, regra: a.rule.mode === "limit" ? `limite ${a.rule.limit}${a.rule.fine ? " (modo fino)" : ""}${a.rule.boost ? `, sobe até ${a.rule.floor}` : ""}` : a.rule.mode, subindo_db: a.boostDb || undefined, modo_fino: a.fine ? (a.fine.err ? "falhou: " + a.fine.err : a.fine.ready ? `ativo, atraso ${a.fine.lat} ms` : "abrindo") : undefined })) })),
    ultimos_ajustes: history.slice(0, 10).map((h) => ({ quando: new Date(h.at).toLocaleString("pt-BR"), fonte: h.name, baixou_db: h.cutDb, durou_s: h.ms == null ? "ainda baixado" : Math.round(h.ms / 1000) })),
  }));
  ctx.handle("tool:audio_toggle", (args) => ({ ligado: toggle(args && "on" in args ? !!args.on : null) }));

  // ------------------------------------------------------------------ começa
  ctx.onStop && ctx.onStop(async () => {
    stopping = true;
    clearTimeout(restartTimer);
    for (const c of engine.restoreAll()) send(c);
    writeJson(F.touched, {});
    if (histTimer) { clearTimeout(histTimer); writeJson(F.hist, history); }
    if (proc) {
      const p = proc;
      send({ c: "quit" });
      await new Promise((r) => { const t = setTimeout(() => { try { p.kill(); } catch { /* já saiu */ } r(); }, 1500); p.on("exit", () => { clearTimeout(t); r(); }); });
    }
  });
  if (migrated && saved.prefs) saveCfg();
  startHelper();
  keepAlive();
  bindHotkey().catch(() => {});
};
