// Interface do Arasaka Audio (fala com o motor por window.piphin).
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const SPEED = { rapida: "Rápida", normal: "Normal", suave: "Suave" };
const SPEED_HINT = { rapida: "volta ao normal em poucos segundos", normal: "espera 2 s e volta aos poucos", suave: "espera mais e volta bem devagar" };
const DB_PER_POINT = 0.6;   // a escala 0..100 cobre 60 dB

const S = { tab: "panel", cfg: null, prefs: {}, status: {}, view: { eps: [] }, history: [], platform: "", hotkeyOk: true, sig: "", showOthers: false };

async function call(ch, ...args) {
  const r = await piphin.invoke(ch, ...args);
  if (!r.ok) throw new Error(r.error);
  return r.data;
}
function toast(text, kind = "") {
  const t = document.createElement("div");
  t.className = "toast " + kind; t.textContent = text;
  $("#toasts").appendChild(t);
  setTimeout(() => t.remove(), 4000);
}
const fmtTime = (ms) => new Date(ms).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const fmtDur = (ms, fine) => ms == null ? (fine ? "cortando picos" : "ainda baixado") : fine ? `picos por ${Math.max(1, Math.round(ms / 1000))} s` : ms < 60000 ? `voltou em ${Math.max(1, Math.round(ms / 1000))} s` : `voltou em ${Math.round(ms / 60000)} min`;
const hotkeyLabel = (h) => String(h || "").replace("CommandOrControl", "Ctrl").replace(/\+/g, " + ");
const pct = (v) => Math.round((v || 0) * 100) + "%";
const appName = (exe) => exe === "*" ? "Todos os apps" : exe === "#system" ? "Sons do sistema" : (findApp(exe) || {}).name || exe;
function findApp(exe) { for (const ep of S.view.eps) { const a = ep.apps.find((x) => x.exe === exe); if (a) return a; } return null; }

function meter(level, rule, big) {
  const lim = rule && rule.mode === "limit" ? rule.limit : null;
  const floor = lim != null && rule.boost ? rule.floor : null;
  const tolW = lim != null ? Math.min(100 - lim, rule.tol / DB_PER_POINT) : 0;
  return `<div class="meter ${big ? "big" : ""} ${lim == null ? "low" : ""}">
    ${lim != null ? `<span class="tol" style="left:${lim}%;width:${tolW}%"></span>` : ""}
    <i style="width:${level || 0}%"></i>
    ${lim != null ? `<span class="mark" style="left:calc(${lim}% - 1px)" title="Altura máxima: ${lim}"></span>` : ""}
    ${floor != null ? `<span class="mark floor" style="left:calc(${floor}% - 1px)" title="Altura mínima: ${floor}"></span>` : ""}
  </div>`;
}

// ------------------------------------------------------------------ navegação
function go(tab) {
  S.tab = tab; S.sig = "";
  for (const b of document.querySelectorAll("#nav .nav")) b.classList.toggle("active", b.dataset.tab === tab);
  render();
}
function render() {
  $("#nHist").textContent = S.history.length ? S.history.length : "";
  const el = $("#content");
  if (S.tab === "panel") el.innerHTML = panel();
  else if (S.tab === "rules") el.innerHTML = rules();
  else if (S.tab === "history") el.innerHTML = historyView();
  else el.innerHTML = settings();
}

// ------------------------------------------------------------------ painel
function statusLine() {
  if (S.platform && S.platform !== "win32") return "Por enquanto o Arasaka Audio funciona só no Windows 10 e 11.";
  if (S.status.state === "error") return "O leitor de som do Windows parou. Tentando de novo...";
  if (S.status.state === "starting") return "Conectando ao som do Windows...";
  const ep = S.view.eps.find((e) => e.def);
  const playing = ep ? ep.apps.filter((a) => a.on).length : 0;
  const cutting = S.view.eps.reduce((n, e) => n + e.apps.filter((a) => a.active).length + (e.active ? 1 : 0), 0);
  if (!S.cfg.enabled) return "Desligado: nenhum volume é mexido. Os medidores continuam mostrando o som.";
  if (cutting) return `Segurando ${cutting === 1 ? "1 fonte que estourou" : cutting + " fontes que estouraram"}. Volta sozinho quando passar.`;
  return ep ? `Vigiando ${playing === 1 ? "1 app tocando" : playing + " apps tocando"} em ${ep.name}.` : "Nenhuma saída de som encontrada.";
}
function panel() {
  const on = S.cfg.enabled;
  const err = S.status.state === "error" && S.status.error ? `<div class="banner err" style="margin-bottom:14px"><i class="i i-triangle-alert"></i> ${esc(S.status.error)} <button class="btn sm" data-act="restart">Tentar agora</button></div>` : "";
  const eps = S.view.eps;
  const main = eps.filter((e) => e.def || e.apps.some((a) => a.on) || e.rule.mode === "limit");
  const others = eps.filter((e) => !main.includes(e));
  return `
    <section class="card power ${on ? "on" : ""}">
      <button class="pbtn" data-act="toggle" title="${on ? "Desligar" : "Ligar"}"><i class="i i-power"></i></button>
      <div class="grow">
        <h2>${on ? "Protegendo seus ouvidos" : "Desligado"}</h2>
        <p id="statusLine">${esc(statusLine())}</p>
      </div>
      ${S.prefs.hotkey ? `<span class="muted" title="Atalho para ligar e desligar de qualquer lugar"><span class="kbd">${esc(hotkeyLabel(S.prefs.hotkey))}</span></span>` : ""}
    </section>
    ${err}
    ${main.map((e) => output(e)).join("") || `<div class="card empty-apps">Nenhuma saída de som ativa encontrada.</div>`}
    ${others.length ? `<button class="btn ghost sm" data-act="others"><i class="i i-chevron-${S.showOthers ? "up" : "down"}"></i>${S.showOthers ? "Esconder" : "Mostrar"} outras saídas (${others.length})</button>
      ${S.showOthers ? others.map((e) => output(e, true)).join("") : ""}` : ""}
    <p class="help" style="margin-top:18px">A barra mostra a altura de cada app <b>dentro do PC</b> (antes do volume geral). A marca amarela é a <b>altura combinada</b>; a faixa clara depois dela é a <b>folga</b>. Passou da folga, o Arasaka Audio baixa o volume daquele app até a marca e devolve o volume de antes quando o som normaliza.</p>`;
}
function output(e, other) {
  const playing = e.apps.filter((a) => a.on || a.active);
  const idle = e.apps.filter((a) => !a.on && !a.active && !a.sys);
  return `<section class="card out ${other ? "other" : ""}" data-ep="${esc(e.id)}">
    <div class="out-head">
      <i class="i ${/fone|head|ouvido/i.test(e.name) ? "i-audio-lines" : /hdmi|nvidia|display|monitor|g5/i.test(e.name) ? "i-monitor" : "i-volume-2"}"></i>
      <div><h3>${esc(e.name)}${e.def ? `<span class="tag">em uso</span>` : ""}</h3>
        <small>Volume geral ${pct(e.vol)}${e.mute ? " · mudo" : ""} · limite geral: ${e.rule.mode === "limit" ? e.rule.limit : "desligado"}</small></div>
      <span class="grow"></span>
      <span data-k="ocut">${e.active ? `<span class="chip cut">baixado ${e.cutDb} dB</span>` : ""}</span>
      <div class="meter-wrap" style="flex:1;max-width:300px" data-k="ometer">${meter(e.level, e.rule)}</div>
      <button class="btn sm" data-act="editOut" data-id="${esc(e.id)}" title="Limite geral desta saída"><i class="i i-sliders-horizontal"></i>Limite geral</button>
    </div>
    <div class="apps">
      ${playing.map((a) => appRow(e, a)).join("") || `<div class="empty-apps">Nada tocando agora.</div>`}
      ${idle.length ? `<div class="empty-apps">Parados: ${idle.map((a) => esc(a.name)).join(", ")}</div>` : ""}
    </div>
  </section>`;
}
function ruleText(r, fine) {
  if (r.mode === "ignore") return `<span class="muted">nunca mexer</span>`;
  if (r.mode === "off") return `<span class="muted">sem limite</span>`;
  let f = "";
  if (fine && fine.err) f = ` · <span class="fine-err" title="${esc(fine.err)}">modo fino não funcionou aqui, usando o normal</span>`;
  else if (fine && fine.ready) f = ` · <span class="fine-on">modo fino · ${fine.lat} ms</span>`;
  else if (r.fine) f = ` · <span class="muted">modo fino abrindo...</span>`;
  const b = r.boost ? ` · sobe até ${r.floor}` : "";
  return `<span class="muted">limite ${r.limit}${b}${r.own ? "" : " (geral)"}</span>${f}`;
}
function volText(a) {
  if (!a.active && a.boostDb >= 0.5) return a.fine && a.fine.ready ? `${pct(a.base)}<br><small class="up">subindo +${a.boostDb} dB</small>` : `${pct(a.base)} → ${pct(a.vol)}<br><small class="up">subindo +${a.boostDb} dB</small>`;
  if (a.noRoom) return `${pct(a.vol)}<br><small class="muted" title="O app já está em 100%: para aumentar além disso, ligue o Fino">sem espaço para subir</small>`;
  if (a.fine && a.fine.ready) return a.active ? `${pct(a.base)}<br><small>pico −${a.cutDb} dB</small>` : pct(a.base);
  return a.active ? `${pct(a.base)} → ${pct(a.vol)}<br><small>−${a.cutDb} dB</small>` : pct(a.vol);
}
function appRow(e, a) {
  return `<div class="app ${a.on ? "" : "idle"}" data-app="${esc(e.id + "|" + a.exe)}">
    <div class="nm"><b title="${esc(a.exe)}">${esc(a.name)}</b><span data-k="rule">${ruleText(a.rule, a.fine)}</span></div>
    <div data-k="meter">${meter(a.level, a.rule)}</div>
    <div class="vol ${a.active ? "cut" : ""}" data-k="vol">${volText(a)}</div>
    <div class="acts">
      ${a.sys || a.rule.mode === "ignore" ? "" : `<button class="btn sm fine-btn ${a.rule.fine ? "on" : ""}" data-act="fine" data-exe="${esc(a.exe)}" title="Modo fino: corta só o instante do estouro (explosão, grito) e deixa o resto igual. Atrasa o som deste app em uns 30 ms."><i class="i i-zap"></i>Fino ${a.rule.fine ? "ligado" : "desligado"}</button>`}
      <button class="btn sm" data-act="editApp" data-exe="${esc(a.exe)}"><i class="i i-sliders-horizontal"></i>Regra</button>
    </div>
  </div>`;
}
// atualização ao vivo: só mexe nas barras e números; refaz tudo quando muda o que aparece
function sigOf(v) {
  return JSON.stringify([S.cfg.enabled, S.showOthers, S.status.state, v.eps.map((e) => [e.id, e.def, e.mute, Math.round(e.vol * 100), e.rule, e.apps.map((a) => [a.exe, a.on || a.active, a.rule, !!(a.fine && a.fine.err), !!a.noRoom])])]);
}
function live() {
  if (S.tab !== "panel" || !$("#content .power")) return;
  const sig = sigOf(S.view);
  if (sig !== S.sig) { S.sig = sig; render(); return; }
  $("#statusLine").textContent = statusLine();
  for (const e of S.view.eps) {
    const sec = document.querySelector(`[data-ep="${CSS.escape(e.id)}"]`);
    if (!sec) continue;
    setMeter($('[data-k="ometer"]', sec), e.level);
    $('[data-k="ocut"]', sec).innerHTML = e.active ? `<span class="chip cut">baixado ${e.cutDb} dB</span>` : "";
    for (const a of e.apps) {
      const row = sec.querySelector(`[data-app="${CSS.escape(e.id + "|" + a.exe)}"]`);
      if (!row) continue;
      setMeter($('[data-k="meter"]', row), a.level);
      const vol = $('[data-k="vol"]', row);
      vol.classList.toggle("cut", a.active);
      vol.innerHTML = volText(a);
      $('[data-k="rule"]', row).innerHTML = ruleText(a.rule, a.fine);
    }
  }
  if (S.editor) S.editor.tick();
}
function setMeter(wrap, level) { const i = wrap && wrap.querySelector(".meter > i"); if (i) i.style.width = (level || 0) + "%"; }

// ------------------------------------------------------------------ editor de regra (app ou saída)
function openEditor({ scope, key, title, rule, inherit }) {
  const r = { mode: "limit", limit: 80, tol: 3, speed: "normal", floor: 60, maxBoost: 12, ...(rule || {}) };
  let mode = rule ? r.mode : inherit ? "inherit" : scope === "output" ? "off" : "limit";
  const modes = scope === "output"
    ? [["limit", "Limitar"], ["off", "Desligado"]]
    : key === "*" ? [["limit", "Limitar"], ["off", "Não limitar"]]
      : [["inherit", "Seguir a regra geral"], ["limit", "Limite próprio"], ["ignore", "Nunca mexer"]];
  const box = $("#modalBox");
  box.innerHTML = `<div class="editor" data-mode="${mode}">
    <div><h3>${esc(title)}</h3><p class="hint" style="margin-top:4px">${scope === "output" ? "Limite para tudo o que sai por aqui. Quando passa, o Arasaka Audio baixa o volume geral desta saída e devolve depois." : key === "*" ? "Vale para todo app que não tem regra própria." : "Regra só para este app."}</p></div>
    <div class="seg" id="edMode">${modes.map(([k, t]) => `<button data-m="${k}" class="${k === mode ? "active" : ""}">${t}</button>`).join("")}</div>
    <div class="lim-only">
      <label class="lbl">Altura combinada <b id="edLimV">${r.limit}</b></label>
      <input type="range" id="edLim" min="5" max="100" step="1" value="${r.limit}">
      <div class="live" style="margin-top:8px"><span class="muted" style="font-size:12px">agora</span><div id="edMeter" style="flex:1"></div>
        <button class="btn sm" id="edNow" title="Usa a altura dos últimos segundos como a certa"><i class="i i-crosshair"></i>Usar a altura de agora</button></div>
      <p class="hint">Dica: deixe tocando algo na altura que você gosta e clique em "Usar a altura de agora".</p>
    </div>
    <div class="lim-only">
      <label class="lbl">Folga antes de agir <b id="edTolV">${r.tol} dB</b></label>
      <input type="range" id="edTol" min="0" max="12" step="1" value="${r.tol}">
      <p class="hint">Quanto o som pode passar da altura combinada sem o volume ser mexido. Mais folga = mexe menos vezes.</p>
    </div>
    <div class="lim-only boostbox" ${scope === "output" ? 'style="display:none"' : ""}>
      <div class="row" style="justify-content:space-between"><div><h4 style="margin:0">Subir quando estiver baixo</h4>
        <p class="hint" style="margin:2px 0 0">Som baixo por uns segundos (um vídeo gravado baixinho, uma voz fraca) sobe devagar até a altura mínima. Silêncio não sobe, e nunca passa da altura combinada.</p></div>
        <label class="switch"><input type="checkbox" id="edBoost" ${r.boost ? "checked" : ""}><span></span></label></div>
      <div id="edBoostOpts" ${r.boost ? "" : "hidden"} style="margin-top:10px">
        <label class="lbl">Altura mínima <b id="edFloorV">${r.floor}</b></label>
        <input type="range" id="edFloor" min="5" max="100" step="1" value="${r.floor}">
        <label class="lbl" style="margin-top:10px">Aumento máximo <b id="edMaxBV">${r.maxBoost} dB</b></label>
        <input type="range" id="edMaxB" min="1" max="24" step="1" value="${r.maxBoost}">
        <p class="hint">${scope === "output" ? "" : "No modo normal ele só consegue subir até o volume máximo do app (100% no Mixer). Para aumentar além disso, ligue também o modo fino."}</p>
      </div>
    </div>
    <div class="lim-only">
      <label class="lbl">Reação <b class="txt" id="edSpV">${SPEED_HINT[r.speed]}</b></label>
      <div class="seg" id="edSpeed">${Object.entries(SPEED).map(([k, t]) => `<button data-s="${k}" class="${k === r.speed ? "active" : ""}">${t}</button>`).join("")}</div>
    </div>
    ${scope === "app" && key !== "*" ? `<div class="lim-only set" style="padding:12px 0 0;border:0;background:none">
      <div><h4>Modo fino</h4><p class="hint" style="margin:0">Em vez de baixar o volume do app, corta só o instante do estouro (uma explosão, um grito) e deixa o resto do som igual. O som deste app chega uns 30 ms atrasado: ótimo para música, vídeo e jogos casuais; em jogo competitivo ou call, teste antes.</p></div>
      <label class="switch"><input type="checkbox" id="edFine" ${r.fine ? "checked" : ""}><span></span></label></div>` : ""}
    <div class="modal-actions">
      <button class="btn ghost" id="edCancel">Cancelar</button>
      <button class="btn primary" id="edSave"><i class="i i-check"></i>Salvar</button>
    </div>
  </div>`;
  $("#modal").hidden = false;
  const ed = $(".editor", box);
  const drawMeter = () => {
    const lv = scope === "output" ? (S.view.eps.find((e) => e.id === key) || {}).level : (findApp(key) || {}).baseLevel;
    $("#edMeter").innerHTML = meter(lv || 0, { mode: "limit", limit: +$("#edLim").value, tol: +$("#edTol").value, boost: $("#edBoost").checked, floor: +$("#edFloor").value });
  };
  S.editor = { tick: drawMeter };
  drawMeter();
  $("#edMode").onclick = (ev) => { const b = ev.target.closest("button"); if (!b) return; mode = b.dataset.m; ed.dataset.mode = mode; for (const x of $("#edMode").children) x.classList.toggle("active", x === b); };
  $("#edSpeed").onclick = (ev) => { const b = ev.target.closest("button"); if (!b) return; r.speed = b.dataset.s; $("#edSpV").textContent = SPEED_HINT[r.speed]; for (const x of $("#edSpeed").children) x.classList.toggle("active", x === b); };
  $("#edLim").oninput = () => {
    $("#edLimV").textContent = $("#edLim").value;
    if (+$("#edFloor").value > +$("#edLim").value) { $("#edFloor").value = $("#edLim").value; $("#edFloorV").textContent = $("#edLim").value; }
    drawMeter();
  };
  $("#edBoost").onchange = () => { $("#edBoostOpts").hidden = !$("#edBoost").checked; drawMeter(); };
  $("#edFloor").oninput = () => {
    if (+$("#edFloor").value > +$("#edLim").value) $("#edFloor").value = $("#edLim").value;   // mínima nunca acima da máxima
    $("#edFloorV").textContent = $("#edFloor").value; drawMeter();
  };
  $("#edMaxB").oninput = () => { $("#edMaxBV").textContent = $("#edMaxB").value + " dB"; };
  $("#edTol").oninput = () => { $("#edTolV").textContent = $("#edTol").value + " dB"; drawMeter(); };
  $("#edNow").onclick = async () => {
    const lv = await call("measure", scope, key === "*" ? "" : key).catch(() => null);
    if (lv == null) return toast("Pouco som para medir. Deixe tocar uns segundos e tente de novo.");
    $("#edLim").value = lv; $("#edLim").oninput();
    toast("Altura de agora: " + lv);
  };
  $("#edCancel").onclick = closeModal;
  $("#edSave").onclick = async () => {
    const rule = mode === "inherit" ? null : { mode, limit: +$("#edLim").value, tol: +$("#edTol").value, speed: r.speed, fine: !!($("#edFine") && $("#edFine").checked),
      boost: $("#edBoost").checked, floor: +$("#edFloor").value, maxBoost: +$("#edMaxB").value };
    try {
      S.cfg = await call(scope === "output" ? "setOutput" : "setApp", key, rule);
      closeModal(); S.sig = ""; render(); toast("Regra salva");
    } catch (e) { toast(e.message, "err"); }
  };
}
function closeModal() { $("#modal").hidden = true; S.editor = null; }

// ------------------------------------------------------------------ regras
function rules() {
  const apps = Object.entries(S.cfg.apps).filter(([k]) => k !== "*");
  const gen = S.cfg.apps["*"] || { mode: "off" };
  const outs = Object.entries(S.cfg.outputs);
  const epName = (id) => (S.view.eps.find((e) => e.id === id) || {}).name || "Saída desconectada";
  const desc = (r) => r.mode === "ignore" ? "nunca mexer" : r.mode === "off" ? "sem limite" : `limite ${r.limit} · folga ${r.tol} dB · reação ${SPEED[r.speed].toLowerCase()}${r.boost ? ` · sobe até ${r.floor} (máx. +${r.maxBoost} dB)` : ""}${r.fine ? " · modo fino" : ""}`;
  return `
    <div class="p-head"><div><h1>Regras</h1><p>Qual a altura certa de cada coisa. App sem regra própria segue a regra geral.</p></div></div>
    <div class="p-section">Regra geral dos apps</div>
    <div class="card" style="padding:0"><div class="rule-row"><div><b>Todos os apps</b><br><span class="muted">${desc(gen)}</span></div><span></span>
      <button class="btn sm" data-act="editApp" data-exe="*"><i class="i i-pencil"></i>Mudar</button></div></div>
    <div class="p-section">Apps com regra própria</div>
    <div class="card" style="padding:0">${apps.length ? apps.map(([k, r]) => `<div class="rule-row"><div><b>${esc(appName(k))}</b> <span class="tag">${esc(k)}</span><br><span class="muted">${desc(r)}</span></div>
      <button class="btn sm ghost danger" data-act="delApp" data-exe="${esc(k)}" title="Volta a seguir a regra geral"><i class="i i-trash-2"></i></button>
      <button class="btn sm" data-act="editApp" data-exe="${esc(k)}"><i class="i i-pencil"></i>Mudar</button></div>`).join("")
      : `<div class="empty-apps">Nenhuma ainda. No Painel, clique em "Regra" ao lado de um app (ex.: Spotify mais baixo, Discord "nunca mexer").</div>`}</div>
    <div class="p-section">Limite geral das saídas</div>
    <div class="card" style="padding:0">${outs.length ? outs.map(([id, r]) => `<div class="rule-row"><div><b>${esc(epName(id))}</b><br><span class="muted">${desc(r)}</span></div>
      <button class="btn sm ghost danger" data-act="delOut" data-id="${esc(id)}"><i class="i i-trash-2"></i></button>
      <button class="btn sm" data-act="editOut" data-id="${esc(id)}"><i class="i i-pencil"></i>Mudar</button></div>`).join("")
      : `<div class="empty-apps">Nenhuma. Use "Limite geral" no Painel para pôr um teto no fone ou nas caixas.</div>`}</div>
    <div class="p-section">Segurança</div>
    <div class="settings"><div class="set card flat"><div><h4>Maior corte</h4><p>O Arasaka Audio nunca baixa mais do que isso de uma vez (o som nunca some).</p></div>
      <div class="row"><input type="range" id="maxCut" min="6" max="40" step="1" value="${S.cfg.maxCut}" style="accent-color:var(--p-accent)"><b id="maxCutV" class="mono">${S.cfg.maxCut} dB</b></div></div></div>`;
}

// ------------------------------------------------------------------ histórico
function historyView() {
  return `<div class="p-head"><div><h1>Histórico</h1><p>Cada vez que algo estourou e o volume foi baixado.</p></div>
    <div class="actions">${S.history.length ? `<button class="btn sm ghost" data-act="clearHist"><i class="i i-trash-2"></i>Limpar</button>` : ""}</div></div>
    <div class="card hist" style="padding:0">${S.history.length ? S.history.map((h) => `<div class="hrow">
      <time>${fmtTime(h.at)}</time>
      <div><b>${esc(h.scope === "output" ? "Saída inteira" : h.name)}</b> <span class="muted">· ${esc(h.epName || "")}</span></div>
      <span class="db">${h.fine ? "pico " : ""}−${h.cutDb} dB</span>
      <span class="dur">${fmtDur(h.ms, h.fine)}</span></div>`).join("")
      : `<div class="empty-apps">Nada ainda. Quando alguma coisa estourar, aparece aqui.</div>`}</div>`;
}

// ------------------------------------------------------------------ ajustes
function settings() {
  const p = S.prefs;
  return `<div class="p-head"><div><h1>Ajustes</h1></div></div>
  <div class="settings">
    <div class="set card flat"><div><h4>Avisar quando baixar</h4><p>Desligado de fábrica. Se ligar: uma notificação discreta quando algo estoura de verdade (no máximo uma por app a cada 10 minutos) e ao ligar/desligar pelo atalho.</p></div>
      <label class="switch"><input type="checkbox" data-pref="notify" ${p.notify ? "checked" : ""}><span></span></label></div>
    <div class="set card flat"><div><h4>Continuar com a Central fechada</h4><p>Fechar a janela só esconde a Central perto do relógio, e o volume continua protegido.</p></div>
      <label class="switch"><input type="checkbox" data-pref="background" ${p.background ? "checked" : ""}><span></span></label></div>
    <div class="set card flat"><div><h4>Atalho para ligar e desligar</h4><p>Funciona em qualquer lugar, até dentro do jogo. Deixe vazio para não usar.${S.hotkeyOk ? "" : ` <b style="color:var(--p-err)">Esse atalho já está em uso por outro programa.</b>`}</p></div>
      <div class="row"><input class="input" id="hotkey" value="${esc(p.hotkey || "")}" placeholder="CommandOrControl+Alt+L" style="width:220px"><button class="btn sm" data-act="saveHotkey">Salvar</button></div></div>
    <div class="set card flat"><div><h4>Leitor de som do Windows</h4><p>${S.status.state === "running" ? "Funcionando." : esc(S.status.error || S.status.state || "")}</p></div>
      <button class="btn sm" data-act="restart"><i class="i i-refresh-cw"></i>Reiniciar</button></div>
  </div>
  <div class="p-section">Como funciona</div>
  <div class="card help">
    <p>O Arasaka Audio olha a altura do som de cada app (Spotify, navegador, jogo, Discord...) várias vezes por segundo. Se um deles passa da <b>altura combinada</b> mais a <b>folga</b>, ele baixa o volume <b>só daquele app</b> no Mixer de Volume do Windows, até voltar à altura combinada.</p>
    <p>Quando o som normaliza, ele espera um pouco e devolve o volume de antes, aos poucos, para não ficar sobe e desce. Se você mexer no volume no meio, ele respeita o que você escolheu.</p>
    <p><b>Subir quando estiver baixo</b> (na regra de cada app): se o som fica abaixo da <b>altura mínima</b> por uns segundos, o Arasaka Audio sobe devagar, até o aumento máximo que você escolher. Silêncio e pausas não sobem, e uma parte alta que chegue é cortada na hora. No modo normal ele só sobe até o volume máximo do app (100%); com o modo fino ligado ele amplifica de verdade.</p>
    <p><b>Modo fino</b> (botão "Fino" em cada app): o Arasaka Audio passa o som do app por um limitador próprio, que corta só o instante do estouro (uma explosão, um grito) em milésimos de segundo e deixa o resto igual. O app fica em 0,1% no Mixer e a versão tratada toca no lugar, com uns 30 ms de atraso. Desligou, tudo volta como estava.</p>
    <p>Ao desligar, fechar a Central ou desinstalar, todos os volumes voltam ao que você tinha deixado. Não precisa de administrador e nada sai do seu PC.</p>
  </div>`;
}

// ------------------------------------------------------------------ ações
document.addEventListener("click", async (ev) => {
  const nav = ev.target.closest("#nav .nav");
  if (nav) return go(nav.dataset.tab);
  if (ev.target.id === "modal") return closeModal();
  const b = ev.target.closest("[data-act]");
  if (!b) return;
  const act = b.dataset.act;
  try {
    if (act === "toggle") { S.cfg.enabled = await call("toggle"); S.sig = ""; render(); }
    else if (act === "others") { S.showOthers = !S.showOthers; S.sig = ""; render(); }
    else if (act === "restart") { await call("restart"); toast("Reiniciando o leitor de som..."); }
    else if (act === "editApp") {
      const exe = b.dataset.exe;
      openEditor({ scope: "app", key: exe, title: exe === "*" ? "Regra geral dos apps" : appName(exe), rule: S.cfg.apps[exe], inherit: exe !== "*" });
    }
    else if (act === "editOut") {
      const id = b.dataset.id;
      openEditor({ scope: "output", key: id, title: "Limite geral · " + ((S.view.eps.find((e) => e.id === id) || {}).name || "saída"), rule: S.cfg.outputs[id] });
    }
    else if (act === "fine") {
      const exe = b.dataset.exe, on = !(S.cfg.apps[exe] && S.cfg.apps[exe].fine);
      S.cfg = await call("setFine", exe, on); S.sig = ""; render();
      toast(on ? "Modo fino ligado: só os picos deste app serão cortados" : "Modo fino desligado");
    }
    else if (act === "delApp") { S.cfg = await call("setApp", b.dataset.exe, null); render(); }
    else if (act === "delOut") { S.cfg = await call("setOutput", b.dataset.id, null); render(); }
    else if (act === "clearHist") { await call("clearHistory"); S.history = []; render(); }
    else if (act === "saveHotkey") {
      const r = await call("setPrefs", { hotkey: $("#hotkey").value.trim() });
      S.prefs = r.prefs; S.hotkeyOk = r.hotkeyOk; render();
      toast(r.hotkeyOk ? "Atalho salvo" : "Esse atalho não pôde ser usado", r.hotkeyOk ? "" : "err");
    }
  } catch (e) { toast(e.message, "err"); }
});
document.addEventListener("change", async (ev) => {
  const t = ev.target;
  if (t.dataset && t.dataset.pref) {
    const r = await call("setPrefs", { [t.dataset.pref]: t.checked }).catch((e) => toast(e.message, "err"));
    if (r) S.prefs = r.prefs;
  } else if (t.id === "maxCut") {
    S.cfg = await call("setMaxCut", +t.value);
  }
});
document.addEventListener("input", (ev) => { if (ev.target.id === "maxCut") $("#maxCutV").textContent = ev.target.value + " dB"; });
document.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && !$("#modal").hidden) closeModal(); });

piphin.on("live", (v) => { S.view = v; live(); });
piphin.on("status", (s) => { S.status = s; S.sig = ""; live(); });
piphin.on("cfg", (c) => { S.cfg = c; S.sig = ""; if (S.tab !== "panel") render(); else live(); });
piphin.on("history", (items) => {
  for (const h of items) { const i = S.history.findIndex((x) => x.id === h.id); if (i >= 0) S.history[i] = h; else S.history.unshift(h); }
  $("#nHist").textContent = S.history.length || "";
  if (S.tab === "history") render();
});

(async () => {
  const st = await call("state");
  Object.assign(S, st, { view: st.view || { eps: [] } });
  go("panel");
})().catch((e) => { $("#content").innerHTML = `<div class="banner err">${esc(e.message)}</div>`; });
