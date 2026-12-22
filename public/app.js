"use strict";
/* Armazém 3D Sistema — frontend (sem dependências, funciona offline após o primeiro carregamento dos arquivos). */
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const arr = (v) => (Array.isArray(v) ? v : v && Array.isArray(v.items) ? v.items : v && Array.isArray(v.data) ? v.data : []);
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const fmtN = (v) => num(v).toLocaleString("pt-BR", { maximumFractionDigits: 2 });
const fmtDate = (v) => { if (!v) return "—"; const d = new Date(v); return isNaN(d) ? String(v) : d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }); };
const fmtDay = (v) => { if (!v) return "—"; const d = new Date(v); return isNaN(d) ? String(v) : d.toLocaleDateString("pt-BR"); };
function dur(ms) {
  ms = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(ms / 86400), h = Math.floor(ms % 86400 / 3600), m = Math.floor(ms % 3600 / 60), s = ms % 60;
  const p = (n) => String(n).padStart(2, "0");
  return (d ? d + "d " : "") + p(h) + ":" + p(m) + ":" + p(s);
}
function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => { t.hidden = true; }, 4200);
}

const S = {
  user: null, company: null, tab: "sinotico", authTab: "login", authError: "", authBusy: false,
  materials: [], equipment: [], checklists: [], anomalies: [], kpis: null, notifications: [],
  movements: [], users: [], invites: [], reports: null, loading: true, loadError: "",
  anomFilter: { status: "todas", q: "" }, gestaoSec: "materiais", checkFilter: "todos",
  selectedMaterialId: null, lastSync: null, polling: null,
};
const role = () => String((S.user && (S.user.role || S.user.perfil)) || "").toLowerCase();
const isManager = () => role() === "gestor";
const canRespond = () => role() === "gestor" || role() === "responsavel";
const roleLabel = (r) => ({ manager: "Gestor", gestor: "Gestor", admin: "Gestor", owner: "Gestor", responsible: "Responsável", responsavel: "Responsável", operator: "Operador", operador: "Operador", viewer: "Consulta" }[String(r || "").toLowerCase()] || r || "Operador");

/* ---------------- API (cookie same-origin) ---------------- */
async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || "GET",
    credentials: "same-origin",
    headers: opts.body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  let data = null;
  const text = await res.text().catch(() => "");
  if (text) { try { data = JSON.parse(text); } catch { data = { message: text }; } }
  if (res.status === 401 && !opts.allow401) { onSessionExpired(); }
  if (!res.ok) {
    const e = new Error((data && (data.message || data.error)) || ("Erro " + res.status + ". Tente novamente."));
    e.status = res.status; e.data = data; throw e;
  }
  return data || {};
}
function onSessionExpired() {
  if (!S.user) return;
  S.user = null; S.company = null; stopPolling(); closeModal();
  S.authError = "Sua sessão expirou. Entre novamente.";
  render();
}

/* ---------------- normalização de campos (backend pode variar nomes) ---------------- */
const pick = (o, keys, d = "") => { for (const k of keys) if (o && o[k] !== undefined && o[k] !== null && o[k] !== "") return o[k]; return d; };
const mat = {
  id: (m) => pick(m, ["id", "_id"]),
  code: (m) => pick(m, ["code", "codigo", "sku", "reference", "referencia"]),
  name: (m) => pick(m, ["name", "nome", "description", "descricao", "product", "produto"], "Sem nome"),
  lot: (m) => pick(m, ["lot", "lote", "batch"]),
  qty: (m) => num(pick(m, ["quantity", "quantidade", "qty", "stock", "estoque"], 0)),
  weight: (m) => {
    const total = pick(m, ["totalWeightKg", "totalWeight", "weight", "peso", "weightKg", "pesoKg"], "");
    if (total !== "") return num(total);
    const unit = num(pick(m, ["unitWeightKg", "unitWeight"], 0));
    return unit ? Math.round(unit * num(pick(m, ["quantity", "quantidade", "qty"], 0)) * 1000) / 1000 : 0;
  },
  address: (m) => {
    const text = pick(m, ["addressText", "enderecoTexto"], "");
    if (typeof text === "string" && text) return text;
    const a = pick(m, ["address", "endereco", "location", "localizacao", "slot"], "");
    if (typeof a === "string") return a;
    if (a && typeof a === "object") return [a.aisle, a.module, a.level, a.bay].filter((x) => x !== undefined && x !== null && x !== "").join("-");
    return "";
  },
  status: (m) => pick(m, ["status", "situacao"], "ativo"),
  expiry: (m) => pick(m, ["expiry", "expiryDate", "validade", "validUntil", "expiresAt"]),
};
const eqp = {
  id: (e) => pick(e, ["id", "_id"]),
  code: (e) => pick(e, ["code", "codigo"]),
  name: (e) => pick(e, ["name", "nome"], "Equipamento"),
  type: (e) => pick(e, ["type", "tipo"]),
  status: (e) => pick(e, ["status", "situacao"], "ativo"),
  location: (e) => pick(e, ["location", "localizacao", "address", "endereco", "sector", "setor"]),
};
const anom = {
  id: (a) => pick(a, ["id", "_id"]),
  title: (a) => pick(a, ["title", "titulo", "name", "nome"], "Anomalia"),
  desc: (a) => pick(a, ["description", "descricao", "details", "detalhes"]),
  status: (a) => String(pick(a, ["status", "situacao"], "aberta")).toLowerCase(),
  severity: (a) => String(pick(a, ["severity", "gravidade", "priority", "prioridade"], "media")).toLowerCase(),
  category: (a) => pick(a, ["category", "categoria", "type", "tipo"]),
  location: (a) => pick(a, ["location", "localizacao", "address", "endereco", "sector", "setor"]),
  created: (a) => pick(a, ["createdAt", "created_at", "criadaEm"]),
  accepted: (a) => pick(a, ["acceptedAt", "aceitaEm"]),
  started: (a) => pick(a, ["startedAt", "iniciadaEm"]),
  resolved: (a) => pick(a, ["resolvedAt", "resolvidaEm"]),
  cause: (a) => pick(a, ["cause", "causa", "rootCause"]),
  action: (a) => pick(a, ["action", "acao", "correctiveAction", "solution", "solucao"]),
  reporter: (a) => pick(a, ["reporterName", "reportedByName", "createdByName", "reporter", "reportedBy"]),
  assignee: (a) => pick(a, ["assigneeName", "responsibleName", "acceptedByName", "assignee", "responsible", "responsavel"]),
  events: (a) => arr(pick(a, ["events", "history", "historico", "timeline"], [])),
};
const statusInfo = (s) => {
  s = String(s || "").toLowerCase();
  if (/resolv|conclu|fechad|done|closed|ok|ativo|active|dispon/.test(s)) return { label: s === "ok" ? "OK" : cap(s), cls: "ok" };
  if (/andamento|progress|iniciad|started|manuten|aguard/.test(s)) return { label: cap(s), cls: "warn" };
  if (/aceit|accepted/.test(s)) return { label: cap(s), cls: "info" };
  if (/abert|open|pendente|pending|inativ|bloquead|vencid|critic/.test(s)) return { label: cap(s), cls: "bad" };
  return { label: cap(s || "—"), cls: "" };
};
const cap = (s) => { s = String(s || "").replace(/[_-]/g, " "); return s ? s[0].toUpperCase() + s.slice(1) : "—"; };
const sevInfo = (s) => /crit|alta|high|urgente/.test(s) ? { label: cap(s), cls: "bad" } : /baix|low/.test(s) ? { label: cap(s), cls: "ok" } : { label: cap(s || "Média"), cls: "warn" };
const pill = (info) => `<span class="pill ${info.cls}">${esc(info.label)}</span>`;

/* ---------------- modal ---------------- */
function openModal(html, label) {
  $("#modal-root").innerHTML = `<div class="overlay" data-close><div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(label || "Detalhes")}">${html}</div></div>`;
  const sheet = $(".sheet");
  sheet.addEventListener("click", (e) => e.stopPropagation());
  $(".overlay").addEventListener("click", closeModal);
  const first = sheet.querySelector("input,select,textarea,button:not(.x)") || sheet.querySelector("button");
  if (first) first.focus();
}
function closeModal() { $("#modal-root").innerHTML = ""; }
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeModal(); });
const sheetHead = (title, sub) => `<div class="sheet-head"><div class="grow"><h2>${esc(title)}</h2>${sub ? `<p class="muted small" style="margin-top:3px">${esc(sub)}</p>` : ""}</div><button type="button" class="icon-btn x" aria-label="Fechar" onclick="closeModal()">✕</button></div>`;

/* ================= AUTH ================= */
function renderAuth() {
  const t = S.authTab;
  const tabBtn = (id, label) => `<button type="button" role="tab" aria-selected="${t === id}" data-authtab="${id}">${label}</button>`;
  let form = "";
  if (t === "login") form = `
    <form id="f-login" novalidate>
      <label class="f"><span>E-mail</span><input class="inp" name="email" type="email" autocomplete="email" required placeholder="voce@empresa.com.br"></label>
      <label class="f"><span>Senha</span><input class="inp" name="password" type="password" autocomplete="current-password" required placeholder="Sua senha"></label>
      <button class="btn primary" style="width:100%" ${S.authBusy ? "disabled" : ""}>${S.authBusy ? "Entrando…" : "Entrar"}</button>
      <button type="button" class="btn ghost sm" style="width:100%;margin-top:8px" data-authtab="reset">Esqueci minha senha</button>
    </form>`;
  else if (t === "register") form = `
    <form id="f-register" novalidate>
      <p class="muted small" style="margin-bottom:14px">Crie a empresa e a conta do gestor. Você recebe códigos de recuperação para guardar em local seguro.</p>
      <label class="f"><span>Nome da empresa</span><input class="inp" name="companyName" autocomplete="organization" required placeholder="Ex.: Distribuidora Exemplo"></label>
      <label class="f"><span>Seu nome (gestor)</span><input class="inp" name="name" autocomplete="name" required placeholder="Nome completo"></label>
      <label class="f"><span>E-mail</span><input class="inp" name="email" type="email" autocomplete="email" required placeholder="voce@empresa.com.br"></label>
      <label class="f"><span>Senha</span><input class="inp" name="password" type="password" autocomplete="new-password" required minlength="6" placeholder="Mínimo de 6 caracteres"></label>
      <button class="btn primary" style="width:100%" ${S.authBusy ? "disabled" : ""}>${S.authBusy ? "Criando…" : "Criar empresa e entrar"}</button>
    </form>`;
  else if (t === "invite") form = `
    <form id="f-invite" novalidate>
      <p class="muted small" style="margin-bottom:14px">Use o código de convite que o gestor da sua empresa enviou para você.</p>
      <label class="f"><span>Código do convite</span><input class="inp" name="code" required placeholder="Cole o código aqui" autocomplete="off"></label>
      <label class="f"><span>Seu nome</span><input class="inp" name="name" autocomplete="name" required placeholder="Nome completo"></label>
      <label class="f"><span>E-mail</span><input class="inp" name="email" type="email" autocomplete="email" required placeholder="voce@empresa.com.br"></label>
      <label class="f"><span>Crie uma senha</span><input class="inp" name="password" type="password" autocomplete="new-password" required minlength="6" placeholder="Mínimo de 6 caracteres"></label>
      <button class="btn primary" style="width:100%" ${S.authBusy ? "disabled" : ""}>${S.authBusy ? "Entrando…" : "Entrar com convite"}</button>
    </form>`;
  else form = `
    <form id="f-reset" novalidate>
      <p class="muted small" style="margin-bottom:14px">Informe seu e-mail, um código de recuperação válido e a nova senha. Cada código só pode ser usado uma vez.</p>
      <label class="f"><span>E-mail</span><input class="inp" name="email" type="email" autocomplete="email" required placeholder="voce@empresa.com.br"></label>
      <label class="f"><span>Código de recuperação</span><input class="inp" name="code" required placeholder="Ex.: ABCD-1234" autocomplete="off"></label>
      <label class="f"><span>Nova senha</span><input class="inp" name="newPassword" type="password" autocomplete="new-password" required minlength="6" placeholder="Mínimo de 6 caracteres"></label>
      <button class="btn primary" style="width:100%" ${S.authBusy ? "disabled" : ""}>${S.authBusy ? "Redefinindo…" : "Redefinir senha"}</button>
      <button type="button" class="btn ghost sm" style="width:100%;margin-top:8px" data-authtab="login">Voltar para entrar</button>
    </form>`;

  $("#app").innerHTML = `
  <div class="auth-wrap"><div class="auth">
    <section>
      <div class="brand-mark"><div class="logo" aria-hidden="true">▦</div>
        <div class="brand-hud"><div class="t1">SCADA <span>3D</span> · ARMAZÉM</div><div class="t2">Armazém 3D Sistema · dados reais da sua empresa</div></div></div>
      <h1 style="margin-top:24px">Seu armazém inteiro,<br><span style="color:#4da3ff">em uma tela só.</span></h1>
      <p class="muted" style="margin-top:12px;max-width:52ch">Sinótico 3D das prateleiras, indicadores, checklists de equipamentos e anomalias com cronômetro de aceite — para gestor e equipe, no celular ou no computador.</p>
      <div class="hero-feats">
        <div class="feat"><span class="ic" aria-hidden="true">🧭</span><div><b>Sinótico 3D</b><span>Toque numa caixa e veja código, lote, quantidade, peso e endereço.</span></div></div>
        <div class="feat"><span class="ic" aria-hidden="true">📊</span><div><b>Indicadores ao vivo</b><span>Ocupação, movimentações, checklists e tempos de atendimento.</span></div></div>
        <div class="feat"><span class="ic" aria-hidden="true">🚨</span><div><b>Anomalias com cronômetro</b><span>Do registro ao aceite e à resolução, com histórico completo.</span></div></div>
      </div>
    </section>
    <section class="card" aria-label="Acesso">
      <div class="auth-tabs" role="tablist" aria-label="Formas de acesso">
        ${tabBtn("login", "Entrar")}${tabBtn("register", "Criar empresa")}${tabBtn("invite", "Tenho convite")}
      </div>
      ${S.authError ? `<div class="alert err" role="alert">${esc(S.authError)}</div>` : ""}
      ${form}
    </section>
  </div></div>`;

  $$("[data-authtab]").forEach((b) => b.addEventListener("click", () => { S.authTab = b.dataset.authtab; S.authError = ""; renderAuth(); }));
  const bind = (id, fn) => { const f = $(id); if (f) f.addEventListener("submit", (e) => { e.preventDefault(); fn(new FormData(f)); }); };
  bind("#f-login", (fd) => authAction(() => api("/api/auth/login", { method: "POST", allow401: true, body: { email: fd.get("email").trim(), password: fd.get("password") } })));
  bind("#f-register", (fd) => authAction(() => api("/api/auth/register", { method: "POST", allow401: true, body: { companyName: fd.get("companyName").trim(), name: fd.get("name").trim(), email: fd.get("email").trim(), password: fd.get("password") } }), true));
  bind("#f-invite", (fd) => authAction(() => api("/api/auth/register-invite", { method: "POST", allow401: true, body: { code: fd.get("code").trim(), name: fd.get("name").trim(), email: fd.get("email").trim(), password: fd.get("password") } }), true));
  bind("#f-reset", async (fd) => {
    S.authBusy = true; S.authError = ""; renderAuth();
    try {
      await api("/api/auth/reset", { method: "POST", allow401: true, body: { email: fd.get("email").trim(), code: fd.get("code").trim(), newPassword: fd.get("newPassword") } });
      S.authTab = "login"; toast("Senha redefinida. Entre com a nova senha.");
    } catch (e) { S.authError = e.message; }
    S.authBusy = false; renderAuth();
  });
}
async function authAction(fn, showCodes) {
  S.authBusy = true; S.authError = ""; renderAuth();
  try {
    const data = await fn();
    if (data.user) S.user = data.user;
    if (data.company) S.company = data.company;
    if (!S.user) { const me = await api("/api/auth/me", { allow401: true }); S.user = me.user || me; S.company = me.company || S.company; }
    S.authBusy = false;
    await enterApp();
    const codes = arr(data.recoveryCodes || data.recovery_codes);
    if (showCodes && codes.length) showRecoveryCodes(codes);
    else toast("Bem-vindo" + (S.user && S.user.name ? ", " + String(S.user.name).split(" ")[0] : "") + "!");
  } catch (e) {
    S.authBusy = false; S.authError = e.message || "Não foi possível entrar."; renderAuth();
  }
}
function showRecoveryCodes(codes) {
  openModal(`${sheetHead("Guarde seus códigos de recuperação", "Eles aparecem uma única vez. Sem eles, não há como redefinir a senha se você esquecê-la.")}
    <div class="alert warn">⚠️ Copie ou baixe agora e guarde em local seguro (gerenciador de senhas, por exemplo). Não compartilhe com ninguém.</div>
    <div class="codes">${codes.map((c) => `<code>${esc(c)}</code>`).join("")}</div>
    <div class="row">
      <button class="btn primary grow" id="rc-copy">📋 Copiar códigos</button>
      <button class="btn grow" id="rc-download">⬇️ Baixar arquivo</button>
    </div>
    <button class="btn ghost" style="width:100%;margin-top:10px" onclick="closeModal()">Já guardei, continuar</button>`, "Códigos de recuperação");
  $("#rc-copy").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(codes.join("\n")); toast("Códigos copiados."); }
    catch { toast("Não foi possível copiar. Baixe o arquivo."); }
  });
  $("#rc-download").addEventListener("click", () => {
    const blob = new Blob(["Armazém 3D Sistema — códigos de recuperação\nGerados em " + new Date().toLocaleString("pt-BR") + "\n\n" + codes.join("\n") + "\n"], { type: "text/plain" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "codigos-de-recuperacao.txt"; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  });
}

/* ================= SHELL / DADOS ================= */
async function enterApp() {
  S.loading = true; render();
  await loadBootstrap(false);
  startPolling();
}
async function loadBootstrap(silent) {
  try {
    const d = await api("/api/bootstrap");
    if (d.user) S.user = d.user;
    if (d.company) S.company = d.company;
    S.materials = arr(d.materials); S.equipment = arr(d.equipment);
    S.checklists = arr(d.checklists); S.anomalies = arr(d.anomalies);
    S.kpis = d.kpis || null; S.notifications = arr(d.notifications);
    S.movements = arr(d.movements);
    if (d.users) S.users = arr(d.users);
    if (d.invites) S.invites = arr(d.invites);
    S.loadError = ""; S.lastSync = new Date();
  } catch (e) {
    if (e.status !== 401 && !silent) S.loadError = e.message;
    if (!silent && e.status !== 401) toast("Erro ao carregar: " + e.message);
  }
  S.loading = false;
}
function startPolling() {
  stopPolling();
  S.polling = setInterval(async () => {
    if (!S.user || document.hidden) return;
    await loadBootstrap(true);
    const extra = await Promise.allSettled([api("/api/kpis"), api("/api/anomalies"), api("/api/notifications")]);
    if (extra[0].status === "fulfilled" && extra[0].value && typeof extra[0].value === "object")
      S.kpis = extra[0].value.kpis || extra[0].value;
    if (extra[1].status === "fulfilled") { const a = arr(extra[1].value.anomalies || extra[1].value); if (a.length || !S.anomalies.length) S.anomalies = a; }
    if (extra[2].status === "fulfilled") S.notifications = arr(extra[2].value.notifications || extra[2].value);
    updateChrome();
    const editing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement && document.activeElement.tagName || "");
    const modalOpen = !!$(".overlay");
    if (!editing && !modalOpen && ["sinotico", "kpis", "anomalias"].includes(S.tab)) renderView(true);
    else if (S.tab === "sinotico") Stage.refresh();
  }, 5000);
}
function stopPolling() { if (S.polling) clearInterval(S.polling); S.polling = null; }
const unreadCount = () => S.notifications.filter((n) => !(n.read || n.readAt || n.lida)).length;
const openAnomalies = () => S.anomalies.filter((a) => !/resolv|conclu|fechad/.test(anom.status(a))).length;

const TABS = [
  ["sinotico", "🧭", "Sinótico"], ["kpis", "📊", "Indicadores"], ["checklists", "✅", "Checklists"],
  ["anomalias", "🚨", "Anomalias"], ["gestao", "🛠️", "Gestão"],
];
function render() {
  if (!S.user) { Stage.stop(); renderAuth(); return; }
  const companyName = pick(S.company || {}, ["name", "nome"], "Minha empresa");
  const hudCapacity = Stage.rows * Stage.bays * Stage.levels;
  const hudOccupancy = hudCapacity ? Math.round(Math.min(100, S.materials.length / hudCapacity * 100)) : 0;
  const hudEqActive = S.equipment.filter((e) => !/inativ|manuten|parado|quebrad/.test(String(eqp.status(e)).toLowerCase())).length;
  $("#app").innerHTML = `
  <header class="topbar"><div class="topbar-in">
    <div class="logo" aria-hidden="true">▦</div>
    <div class="brand-hud grow"><div class="t1">SCADA <span>3D</span> · ARMAZÉM</div><div class="t2"><b>${esc(companyName)}</b> · ${esc(S.user.name || "")} · ${esc(roleLabel(role()))}</div></div>
    <span class="pill ok" id="sync-pill" title="Atualização automática a cada 5 segundos"><span class="dot"></span> Ao vivo</span>
    <button class="icon-btn" id="btn-notif" aria-label="Notificações">🔔<span class="badge" id="notif-badge" ${unreadCount() ? "" : "hidden"}>${unreadCount()}</span></button>
    <button class="icon-btn" id="btn-account" aria-label="Minha conta">👤</button>
  </div></header>
  <section class="hud-kpis" aria-label="Indicadores principais">
    <div class="hud-kpi blue"><div class="lbl">Materiais</div><div class="val" id="hud-kpi-materials">${fmtN(S.materials.length)}</div></div>
    <div class="hud-kpi"><div class="lbl">Ocupação</div><div class="val" id="hud-kpi-occupancy">${hudOccupancy}<small>%</small></div></div>
    <div class="hud-kpi ok"><div class="lbl">Equipamentos ativos</div><div class="val" id="hud-kpi-equipment">${fmtN(hudEqActive)}<small>/${fmtN(S.equipment.length)}</small></div></div>
    <div class="hud-kpi ${openAnomalies() ? "bad" : "ok"}" id="hud-kpi-anomalies-card"><div class="lbl">Anomalias abertas</div><div class="val" id="hud-kpi-anomalies">${fmtN(openAnomalies())}</div></div>
  </section>
  <nav class="tabs" role="tablist" aria-label="Seções do sistema">
    ${TABS.map(([id, ic, label]) => `<button role="tab" data-tab="${id}" aria-selected="${S.tab === id}"><span class="ic" aria-hidden="true">${ic}</span>${label}${id === "anomalias" && openAnomalies() ? `<span class="nbadge">${openAnomalies()}</span>` : ""}</button>`).join("")}
  </nav>
  <main id="main"><div id="view"></div></main>`;
  $$("[data-tab]").forEach((b) => b.addEventListener("click", () => { S.tab = b.dataset.tab; render(); window.scrollTo({ top: 0 }); }));
  $("#btn-notif").addEventListener("click", openNotifications);
  $("#btn-account").addEventListener("click", openAccount);
  renderView(false);
}
function updateChrome() {
  const badge = $("#notif-badge");
  if (badge) { badge.textContent = unreadCount(); badge.hidden = !unreadCount(); }
  const hudMaterials = $("#hud-kpi-materials");
  if (hudMaterials) {
    const capacity = Stage.rows * Stage.bays * Stage.levels;
    const eqActive = S.equipment.filter((e) => !/inativ|manuten|parado|quebrad/.test(String(eqp.status(e)).toLowerCase())).length;
    hudMaterials.textContent = fmtN(S.materials.length);
    $("#hud-kpi-occupancy").innerHTML = (capacity ? Math.round(Math.min(100, S.materials.length / capacity * 100)) : 0) + "<small>%</small>";
    $("#hud-kpi-equipment").innerHTML = fmtN(eqActive) + "<small>/" + fmtN(S.equipment.length) + "</small>";
    $("#hud-kpi-anomalies").textContent = fmtN(openAnomalies());
    $("#hud-kpi-anomalies-card").className = "hud-kpi " + (openAnomalies() ? "bad" : "ok");
  }
  const pillEl = $("#sync-pill");
  if (pillEl && S.lastSync) pillEl.title = "Atualizado às " + S.lastSync.toLocaleTimeString("pt-BR");
  $$("[data-tab]").forEach((b) => {
    if (b.dataset.tab !== "anomalias") return;
    let nb = b.querySelector(".nbadge");
    if (openAnomalies() && !nb) { nb = document.createElement("span"); nb.className = "nbadge"; b.appendChild(nb); }
    if (nb) { nb.textContent = openAnomalies(); nb.style.display = openAnomalies() ? "" : "none"; }
  });
}
function renderView(keepScroll) {
  const v = $("#view"); if (!v) return;
  const y = window.scrollY;
  if (S.loading) { v.innerHTML = `<div class="card" style="text-align:center;padding:48px 18px"><div class="spinner" role="status" aria-label="Carregando"></div><p class="muted" style="margin-top:16px">Carregando dados do armazém…</p></div>`; return; }
  if (S.tab !== "sinotico") Stage.stop();
  ({ sinotico: viewSinotico, kpis: viewKpis, checklists: viewChecklists, anomalias: viewAnomalies, gestao: viewGestao }[S.tab] || viewSinotico)(v);
  if (keepScroll) window.scrollTo({ top: y });
}
const pageHead = (title, sub, extra = "") => `<div class="page-head"><div class="grow"><h1>${esc(title)}</h1><p>${esc(sub)}</p></div>${extra}</div>
  ${S.loadError ? `<div class="alert err" role="alert">⚠️ ${esc(S.loadError)} <button class="btn sm" style="margin-left:8px" onclick="retryLoad()">Tentar de novo</button></div>` : ""}`;
async function retryLoad() { S.loading = true; renderView(false); await loadBootstrap(false); render(); }

function openAccount() {
  openModal(`${sheetHead(S.user.name || "Minha conta", (S.user.email || "") + " · " + roleLabel(role()))}
    <dl class="kv">
      <dt>Empresa</dt><dd>${esc(pick(S.company || {}, ["name", "nome"], "—"))}</dd>
      <dt>Perfil</dt><dd>${esc(roleLabel(role()))}</dd>
      <dt>E-mail</dt><dd>${esc(S.user.email || "—")}</dd>
    </dl>
    <h3 style="margin:20px 0 8px">Códigos de recuperação</h3>
    <p class="muted small" style="margin-bottom:12px">Gere novos códigos (os antigos deixam de valer). Confirme com sua senha. Eles são mostrados uma única vez.</p>
    <form id="f-newcodes">
      <label class="f"><span>Sua senha atual</span><input class="inp" name="password" type="password" autocomplete="current-password" required></label>
      <button class="btn" style="width:100%">Gerar novos códigos</button>
    </form>
    <button class="btn danger" style="width:100%;margin-top:18px" id="btn-logout">Sair da conta</button>`, "Minha conta");
  $("#f-newcodes").addEventListener("submit", async (e) => {
    e.preventDefault();
    const password = new FormData(e.target).get("password");
    try {
      const d = await api("/api/auth/recovery-codes", { method: "POST", body: { password } });
      const codes = arr(d.recoveryCodes || d.recovery_codes || d.codes);
      if (codes.length) showRecoveryCodes(codes); else toast("Códigos gerados.");
    } catch (err) { toast(err.message); }
  });
  $("#btn-logout").addEventListener("click", async () => {
    try { await api("/api/auth/logout", { method: "POST", allow401: true }); } catch { /* sessão já encerrada */ }
    S.user = null; S.company = null; stopPolling(); closeModal(); S.authTab = "login"; S.authError = ""; render();
  });
}
async function openNotifications() {
  const renderList = () => S.notifications.length ? S.notifications.map((n) => `
    <div class="notif ${n.read || n.readAt ? "" : "unread"}">
      <span aria-hidden="true">${esc(pick(n, ["icon"], "🔔"))}</span>
      <div class="grow"><b>${esc(pick(n, ["title", "titulo"], "Aviso"))}</b>
      <p class="muted small">${esc(pick(n, ["message", "mensagem", "body", "description", "descricao"]))}</p>
      <span class="tiny">${esc(fmtDate(pick(n, ["createdAt", "created_at"])))}</span></div>
    </div>`).join("")
    : `<div class="empty"><div class="big">🔔</div>Nenhuma notificação por aqui.</div>`;
  openModal(`${sheetHead("Notificações", "Avisos internos do sistema, atualizados automaticamente.")}
    <div id="notif-list">${renderList()}</div>
    ${unreadCount() ? `<button class="btn primary" style="width:100%;margin-top:16px" id="notif-read">Marcar todas como lidas</button>` : ""}`, "Notificações");
  const btn = $("#notif-read");
  if (btn) btn.addEventListener("click", async () => {
    try {
      await api("/api/notifications/read", { method: "POST", body: {} });
      S.notifications = S.notifications.map((n) => ({ ...n, read: true }));
      updateChrome(); openNotifications();
    } catch (e) { toast(e.message); }
  });
  try { const d = await api("/api/notifications"); S.notifications = arr(d.notifications || d); const el = $("#notif-list"); if (el) el.innerHTML = renderList(); updateChrome(); } catch { /* mantém a lista atual */ }
}

/* ================= SINÓTICO 3D (Canvas 2D + projeção própria) ================= */
function viewSinotico(v) {
  v.innerHTML = `${pageHead("Sinótico do armazém", "Toque numa caixa para ver o material. Arraste para girar, pinçe para aproximar.")}
  <section class="card stage-card" aria-label="Visualização 3D do armazém">
    <div class="stage" id="stage-wrap">
      <canvas id="stage" aria-label="Mapa 3D das prateleiras, esteiras e empilhadeira" role="img"></canvas>
      <div class="stage-hud">
        <span class="pill info">📦 ${S.materials.length} materiais</span>
        <span class="pill">${S.equipment.length} equipamentos</span>
        ${openAnomalies() ? `<span class="pill bad">🚨 ${openAnomalies()} anomalia(s) aberta(s)</span>` : `<span class="pill ok">✓ Sem anomalias abertas</span>`}
      </div>
      <div class="hud-panel hud-right">
        <div class="searchbox">
          <label class="f" style="margin:0"><span class="hidden">Buscar material</span>
            <input class="inp" id="stage-search" type="search" autocomplete="off" placeholder="🔎 Código, nome, lote ou endereço…" aria-label="Buscar material por código, nome, lote ou endereço">
          </label>
          <div id="stage-suggest"></div>
        </div>
        <button type="button" class="alarm-btn ${openAnomalies() ? "" : "ok"}" id="hud-alarms" aria-label="Abrir anomalias e alarmes">
          <span aria-hidden="true">🚨</span> Alarmes <span class="count">${openAnomalies()}</span>
        </button>
      </div>
      <div class="hud-panel yaxis-hud" aria-label="Controle do Eixo Y">
        <h2><span class="live" aria-hidden="true"></span>Eixo Y · Altura</h2>
        <div class="y-presets" role="group" aria-label="Altura exibida">
          ${[[22, "Todos"], [11, "Meio"], [4.4, "Térreo"]].map(([val, label]) => `<button type="button" data-ypreset="${val}" aria-pressed="${Math.abs(Stage.yMax - val) < 0.01}">${label}</button>`).join("")}
        </div>
        <input type="range" id="y-slice" min="0" max="22" step="0.5" value="${Stage.yMax}" aria-label="Altura máxima exibida em metros">
        <output id="y-out" for="y-slice">${Stage.yMax.toFixed(1).replace(".", ",")} m</output>
        <div class="tiny">0–22 m</div>
      </div>
      <div class="zoom-ctl" aria-label="Controles de zoom">
        <button type="button" id="zoom-in" aria-label="Aproximar">+</button>
        <button type="button" id="zoom-out" aria-label="Afastar">−</button>
        <button type="button" id="zoom-reset" aria-label="Centralizar vista">⌂</button>
      </div>
      <div class="stage-legend">
        <span class="pill"><i class="dot" style="background:#d97706"></i> Com material</span>
        <span class="pill"><i class="dot" style="background:#526b8c"></i> Posição livre</span>
        <span class="pill"><i class="dot" style="background:#3593f7"></i> Selecionado</span>
      </div>
      <div class="hud-panel view-dock">
        <span class="glabel">Vista</span>
        <div class="seg" role="group" aria-label="Vistas">
          ${[["geral", "🏭 Geral"], ["corredor", "🚶 Corredor"], ["esteiras", "🎞️ Esteiras"], ["topo", "🗺️ Topo"]].map(([id, l]) => `<button type="button" data-view="${id}" aria-pressed="${Stage.view === id}">${l}</button>`).join("")}
        </div>
        <div class="seg" role="group" aria-label="Modo de arrastar">
          <button type="button" data-mode="orbit" aria-pressed="${Stage.mode === "orbit"}">🔄 Girar</button>
          <button type="button" data-mode="pan" aria-pressed="${Stage.mode === "pan"}">✋ Mover</button>
        </div>
      </div>
    </div>
    <p class="stage-note">Um dedo gira · dois dedos aproximam no ponto da pinça · toque duplo aproxima · roda do mouse também aproxima. O Eixo Y fatia os níveis de 0 a 22 m.</p>
  </section>
  <div id="stage-detail" style="margin-top:14px"></div>`;

  Stage.mount($("#stage"), $("#stage-wrap"));
  $$("[data-view]").forEach((b) => b.addEventListener("click", () => {
    $$("[data-view]").forEach((x) => x.setAttribute("aria-pressed", x === b));
    Stage.goView(b.dataset.view);
  }));
  $$("[data-mode]").forEach((b) => b.addEventListener("click", () => {
    $$("[data-mode]").forEach((x) => x.setAttribute("aria-pressed", x === b));
    Stage.mode = b.dataset.mode;
  }));
  $("#zoom-in").addEventListener("click", () => Stage.zoomBy(1.3));
  $("#zoom-out").addEventListener("click", () => Stage.zoomBy(1 / 1.3));
  $("#zoom-reset").addEventListener("click", () => Stage.goView("geral"));
  const y = $("#y-slice");
  const syncY = () => {
    y.value = Stage.yMax;
    $("#y-out").textContent = Stage.yMax.toFixed(1).replace(".", ",") + " m";
    $$("[data-ypreset]").forEach((b) => b.setAttribute("aria-pressed", Math.abs(Stage.yMax - Number(b.dataset.ypreset)) < 0.01));
  };
  y.addEventListener("input", () => { Stage.yMax = Number(y.value); syncY(); });
  $$("[data-ypreset]").forEach((b) => b.addEventListener("click", () => { Stage.yMax = Number(b.dataset.ypreset); syncY(); }));
  $("#hud-alarms").addEventListener("click", () => { S.tab = "anomalias"; render(); window.scrollTo({ top: 0 }); });
  bindStageSearch();
  if (S.selectedMaterialId) showMaterialDetail(S.selectedMaterialId, false);
  else if (!S.materials.length) $("#stage-detail").innerHTML = `<div class="empty"><div class="big">📦</div><b>Nenhum material cadastrado ainda.</b><p class="small" style="margin:6px 0 14px">Cadastre materiais na aba Gestão${isManager() ? " ou carregue os dados de exemplo" : ""} para vê-los nas prateleiras.</p>${isManager() ? `<button class="btn primary" onclick="goGestao('materiais')">Ir para Gestão</button>` : ""}</div>`;
}
function goGestao(sec) { S.tab = "gestao"; if (sec) S.gestaoSec = sec; render(); window.scrollTo({ top: 0 }); }

function bindStageSearch() {
  const input = $("#stage-search"), box = $("#stage-suggest");
  if (!input) return;
  const close = () => { box.innerHTML = ""; };
  input.addEventListener("input", () => {
    const q = input.value.trim().toLowerCase();
    if (q.length < 1) return close();
    const hits = S.materials.filter((m) => [mat.id(m), mat.code(m), mat.name(m), mat.lot(m), mat.address(m)].join(" ").toLowerCase().includes(q)).slice(0, 8);
    box.innerHTML = `<div class="suggest" role="listbox">${hits.length ? hits.map((m) => `
      <button type="button" role="option" data-find="${esc(mat.id(m))}"><span aria-hidden="true">📦</span>
      <span class="grow"><b>${esc(mat.code(m) || mat.name(m))}</b> — ${esc(mat.name(m))}
      <small>${esc([mat.lot(m) && "Lote " + mat.lot(m), mat.address(m), fmtN(mat.qty(m)) + " un."].filter(Boolean).join(" · "))}</small></span>
      <span aria-hidden="true">🎯</span></button>`).join("")
      : `<button type="button" disabled>Nenhum material encontrado para “${esc(input.value.trim())}”.</button>`}</div>`;
    $$("[data-find]", box).forEach((b) => b.addEventListener("click", () => { close(); input.blur(); focusMaterial(b.dataset.find); }));
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { const first = box.querySelector("[data-find]"); if (first) first.click(); }
    if (e.key === "Escape") close();
  });
  document.addEventListener("click", (e) => { if (!e.target.closest(".searchbox")) close(); }, { once: true });
}
function focusMaterial(id) {
  S.selectedMaterialId = String(id);
  Stage.flyToMaterial(String(id));
  showMaterialDetail(String(id), true);
}
function showMaterialDetail(id, scroll) {
  const m = S.materials.find((x) => String(mat.id(x)) === String(id));
  const el = $("#stage-detail"); if (!m || !el) return;
  const st = statusInfo(mat.status(m));
  el.innerHTML = `<section class="card" aria-label="Detalhes do material">
    <div class="row"><span style="font-size:1.6rem" aria-hidden="true">📦</span>
      <div class="grow"><h2>${esc(mat.name(m))}</h2><p class="muted small">${esc(mat.code(m) || "Sem código")}${mat.address(m) ? " · " + esc(mat.address(m)) : ""}</p></div>
      ${pill(st)}</div>
    <dl class="kv">
      <dt>Código</dt><dd>${esc(mat.code(m) || "—")}</dd>
      <dt>Lote</dt><dd>${esc(mat.lot(m) || "—")}</dd>
      <dt>Quantidade</dt><dd>${fmtN(mat.qty(m))}</dd>
      <dt>Peso</dt><dd>${mat.weight(m) ? fmtN(mat.weight(m)) + " kg" : "—"}</dd>
      <dt>Endereço</dt><dd>${esc(mat.address(m) || "—")}</dd>
      <dt>Validade</dt><dd>${esc(fmtDay(mat.expiry(m)))}</dd>
      <dt>Status</dt><dd>${esc(st.label)}</dd>
    </dl>
    <div class="row" style="margin-top:14px">
      <button class="btn sm" onclick="focusMaterial('${esc(mat.id(m))}')">🎯 Localizar na prateleira</button>
      ${isManager() ? `<button class="btn sm" onclick="goGestao('materiais')">✏️ Editar na Gestão</button>` : ""}
    </div></section>`;
  if (scroll && window.innerWidth < 760) el.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

const Stage = {
  canvas: null, ctx: null, raf: 0, view: "geral", mode: "orbit", yMax: 22,
  yaw: -0.62, pitch: 0.66, zoom: 1, panX: 0, panY: 0, anim: null,
  slots: [], bays: 10, rows: 4, levels: 5, sig: "", hits: [], pointers: new Map(),
  pinch: null, drag: null, lastTap: { t: 0, x: 0, y: 0 }, highlightUntil: 0,
  ROW_Z: [-10.5, -3.5, 3.5, 10.5], ROW_L: ["A", "B", "C", "D"],

  mount(canvas, wrap) {
    this.stop();
    this.canvas = canvas; this.ctx = canvas.getContext("2d");
    this.refresh(true); this.resize(); this.bind(wrap);
    const loop = (t) => { this.raf = requestAnimationFrame(loop); if (!document.hidden && this.canvas && this.canvas.isConnected) this.draw(t); };
    this.raf = requestAnimationFrame(loop);
  },
  stop() { if (this.raf) cancelAnimationFrame(this.raf); this.raf = 0; this.pointers.clear(); this.pinch = null; this.drag = null; },
  resize() {
    if (!this.canvas) return;
    const r = this.canvas.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 1.75);
    this.canvas.width = Math.max(300, Math.round(r.width * dpr));
    this.canvas.height = Math.max(300, Math.round(r.height * dpr));
    this.dpr = dpr;
  },
  slotPos(row, bay, level) {
    return { x: (bay - (this.bays - 1) / 2) * 2.75, y: 0.35 + level * 1.72, z: this.ROW_Z[row] };
  },
  refresh(force) {
    const sig = S.materials.map((m) => [mat.id(m), mat.address(m), mat.status(m), mat.qty(m)].join(":")).join("|");
    if (!force && sig === this.sig) return;
    this.sig = sig;
    this.bays = Math.min(18, Math.max(9, Math.ceil(S.materials.length * 1.35 / (this.rows * this.levels))));
    const total = this.rows * this.bays * this.levels;
    const taken = new Map();
    const order = [];
    for (let l = 0; l < this.levels; l++) for (let r = 0; r < this.rows; r++) for (let b = 0; b < this.bays; b++) order.push([r, b, l]);
    const key = (r, b, l) => r + "-" + b + "-" + l;
    const parse = (m) => {
      const a = String(mat.address(m) || "").toUpperCase();
      const letter = a.match(/[A-D]/), nums = a.match(/\d+/g) || [];
      const rowF = pick(m, ["rack", "row", "fileira", "rua"]), bayF = pick(m, ["bay", "vao", "coluna"]), levF = pick(m, ["level", "nivel", "andar"]);
      let r = rowF !== "" ? (isNaN(rowF) ? "ABCD".indexOf(String(rowF).toUpperCase()[0]) : num(rowF) - 1) : letter ? "ABCD".indexOf(letter[0]) : -1;
      let b = bayF !== "" ? num(bayF) - 1 : nums.length ? num(nums[0]) - 1 : -1;
      let l = levF !== "" ? num(levF) - 1 : nums.length > 1 ? num(nums[1]) - 1 : -1;
      if (r < 0 || r >= this.rows || b < 0 || b >= this.bays || l < 0 || l >= this.levels) return null;
      return [r, b, l];
    };
    let cursor = 0;
    const nextFree = () => { while (cursor < order.length && taken.has(key(...order[cursor]))) cursor++; return cursor < order.length ? order[cursor++] : null; };
    S.materials.slice(0, total).forEach((m) => {
      let pos = parse(m);
      if (!pos || taken.has(key(...pos))) pos = nextFree();
      if (pos) taken.set(key(...pos), m);
    });
    this.slots = order.map(([r, b, l]) => ({ r, b, l, m: taken.get(key(r, b, l)) || null, ...this.slotPos(r, b, l) }));
  },
  project(x, y, z, st) {
    st = st || this;
    const cy = Math.cos(st.yaw), sy = Math.sin(st.yaw), cp = Math.cos(st.pitch), sp = Math.sin(st.pitch);
    const rx = x * cy + z * sy;
    const rz = -x * sy + z * cy;
    const ry = (y - 2.2) * cp - rz * sp;
    const depth = (y - 2.2) * sp + rz * cp;
    const w = this.canvas.width / this.dpr, h = this.canvas.height / this.dpr;
    const scale = Math.min(w, h) / 34 * st.zoom * (w < 560 ? 1.18 : 1);
    return { x: w / 2 + st.panX + rx * scale, y: h / 2 + st.panY - ry * scale, depth, scale };
  },
  cuboidFaces(faces, cx, cy0, cz, w, h, d, color, opts = {}) {
    const x0 = cx - w / 2, x1 = cx + w / 2, y0 = cy0, y1 = cy0 + h, z0 = cz - d / 2, z1 = cz + d / 2;
    const P = (x, y, z) => this.project(x, y, z);
    const defs = [
      { pts: [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]], n: [0, 1, 0], f: 1.18 },
      { pts: [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], n: [0, 0, 1], f: 0.92 },
      { pts: [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]], n: [0, 0, -1], f: 0.62 },
      { pts: [[x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0]], n: [1, 0, 0], f: 0.78 },
      { pts: [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], n: [-1, 0, 0], f: 0.7 },
    ];
    const sy = Math.sin(this.yaw), cyw = Math.cos(this.yaw), sp = Math.sin(this.pitch), cp = Math.cos(this.pitch);
    defs.forEach((face) => {
      const [nx, ny, nz] = face.n;
      const rz = -nx * sy + nz * cyw;
      const nz2 = ny * sp + rz * cp;
      if (nz2 <= 0.02) return;
      const pts = face.pts.map(([x, y, z]) => P(x, y, z));
      faces.push({ pts, depth: pts.reduce((a, p) => a + p.depth, 0) / 4, fill: shade(color, face.f), alpha: opts.alpha ?? 1, stroke: opts.stroke, id: opts.id });
    });
  },
  line(x1, y1, z1, x2, y2, z2, style, width) {
    const a = this.project(x1, y1, z1), b = this.project(x2, y2, z2), c = this.ctx;
    c.strokeStyle = style; c.lineWidth = width || 1.4; c.beginPath(); c.moveTo(a.x, a.y); c.lineTo(b.x, b.y); c.stroke();
  },
  label(text, x, y, z, color, size) {
    const p = this.project(x, y, z), c = this.ctx;
    c.fillStyle = color; c.font = "800 " + (size || 13) + "px system-ui,sans-serif";
    c.textAlign = "center"; c.textBaseline = "middle"; c.fillText(text, p.x, p.y);
  },
  draw(t) {
    if (!this.canvas || !this.canvas.isConnected) return;
    if (this.anim) this.stepAnim(t);
    const c = this.ctx, w = this.canvas.width / this.dpr, h = this.canvas.height / this.dpr;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    const bg = c.createRadialGradient(w / 2, 0, 10, w / 2, h * 0.15, Math.max(w, h) * 0.95);
    bg.addColorStop(0, "#101a2a"); bg.addColorStop(0.55, "#080d16"); bg.addColorStop(1, "#05080f");
    c.fillStyle = bg; c.fillRect(0, 0, w, h);
    const halfX = this.bays * 2.75 / 2 + 3;
    /* piso */
    const floor = [[-halfX - 4, 0, -17], [halfX + 4, 0, -17], [halfX + 4, 0, 19], [-halfX - 4, 0, 19]].map(([x, y, z]) => this.project(x, y, z));
    c.beginPath(); floor.forEach((p, i) => i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y)); c.closePath();
    c.fillStyle = "#0d1624"; c.fill(); c.strokeStyle = "rgba(120,170,255,.28)"; c.lineWidth = 1.4; c.stroke();
    for (let gx = -halfX; gx <= halfX; gx += 2.75) this.line(gx, 0.01, -16, gx, 0.01, 18, "rgba(93,150,220,.18)", 1);
    for (let gz = -14; gz <= 18; gz += 3.5) this.line(-halfX, 0.01, gz, halfX, 0.01, gz, "rgba(93,150,220,.18)", 1);
    /* corredores sinalizados */
    [-7, 0, 7].forEach((z) => { this.line(-halfX, 0.03, z - 1.4, halfX, 0.03, z - 1.4, "rgba(255,196,0,.42)", 2); this.line(-halfX, 0.03, z + 1.4, halfX, 0.03, z + 1.4, "rgba(255,196,0,.42)", 2); });
    /* letreiro blueprint no piso */
    const sign = this.project(0, 0.04, 13.2);
    c.save();
    c.translate(sign.x, sign.y);
    c.transform(1, -0.18, -0.55, 0.42, 0, 0);
    c.fillStyle = "rgba(120,180,255,.16)";
    c.font = "900 " + Math.max(28, Math.min(74, w * 0.075)) + "px 'Segoe UI',system-ui,sans-serif";
    c.textAlign = "center"; c.textBaseline = "middle";
    c.fillText("ARMAZÉM", 0, 0);
    c.restore();

    const faces = [];
    /* estrutura dos racks */
    const topY = 0.35 + this.levels * 1.72;
    this.ROW_Z.forEach((z, r) => {
      for (let b = 0; b <= this.bays; b++) {
        const x = (b - this.bays / 2) * 2.75;
        this.line(x, 0, z - 1.05, x, topY, z - 1.05, "rgba(126,155,190,.72)", 2.4);
        this.line(x, 0, z + 1.05, x, topY, z + 1.05, "rgba(150,178,214,.82)", 2.4);
      }
      for (let l = 0; l <= this.levels; l++) {
        const y = 0.28 + l * 1.72;
        if (l * 4.4 > this.yMax && l > 0) continue;
        this.line(-halfX + 1.6, y, z + 1.08, halfX - 1.6, y, z + 1.08, "rgba(255,176,46,.72)", 2.6);
        this.line(-halfX + 1.6, y, z - 1.08, halfX - 1.6, y, z - 1.08, "rgba(255,176,46,.38)", 2);
      }
      this.label("Fileira " + this.ROW_L[r], -halfX + 0.4, topY + 0.9, z, "#ffc65c", 13);
    });
    /* caixas */
    this.hits = [];
    const now = performance.now();
    this.slots.forEach((s) => {
      if (s.l * 4.4 >= this.yMax) return;
      if (!s.m) { this.cuboidFaces(faces, s.x, s.y, s.z, 2.25, 1.3, 1.75, "#3d5878", { alpha: 0.30, stroke: "rgba(140,175,220,.34)" }); return; }
      const st = String(mat.status(s.m)).toLowerCase();
      let color = ["#d97706", "#b45309", "#92400e", "#c2700a", "#a16207", "#e08a1e"][hash(String(mat.id(s.m))) % 6];
      if (/vencid|bloquead|danific|critic/.test(st)) color = "#c81e2b";
      else if (/quarenten|aguard|pendente/.test(st)) color = "#2563eb";
      else if (mat.qty(s.m) <= 5) color = "#ea580c";
      const selected = String(mat.id(s.m)) === String(S.selectedMaterialId);
      if (selected) color = "#1f6fd6";
      const pulse = selected && now < this.highlightUntil ? 1 + Math.sin(now / 130) * 0.07 : 1;
      this.cuboidFaces(faces, s.x, s.y, s.z, 2.3 * pulse, 1.38 * pulse, 1.85, color,
        { id: String(mat.id(s.m)), stroke: selected ? "#bfe0ff" : "rgba(60,32,8,.45)" });
    });
    /* esteiras numeradas */
    const beltZ = [15.2, 17.4];
    beltZ.forEach((z, i) => {
      this.cuboidFaces(faces, 0, 0.5, z, halfX * 1.55, 0.3, 1.55, "#162335", { stroke: "rgba(255,196,0,.75)" });
      this.cuboidFaces(faces, 0, 0.82, z - 0.82, halfX * 1.55, 0.16, 0.14, "#eab308", { stroke: "rgba(120,80,0,.5)" });
      this.cuboidFaces(faces, 0, 0.82, z + 0.82, halfX * 1.55, 0.16, 0.14, "#eab308", { stroke: "rgba(120,80,0,.5)" });
      for (let rx = -halfX * 0.72; rx <= halfX * 0.72; rx += 1.35)
        this.line(rx, 0.83, z - 0.68, rx, 0.83, z + 0.68, "rgba(160,190,225,.42)", 1.4);
      for (let k = 0; k < 5; k++) {
        const bx = (((t / 2600 + k / 5 + i * 0.37) % 1) - 0.5) * halfX * 1.45;
        this.cuboidFaces(faces, bx, 0.84, z, 1.5, 0.95, 1.15, i ? "#2563eb" : "#b45309", { stroke: "rgba(0,0,0,.4)" });
      }
    });
    /* trilho + shuttle */
    this.line(-halfX, 0.12, -14.6, halfX, 0.12, -14.6, "rgba(93,176,255,.65)", 3);
    const shuttleX = Math.sin(t / 3400) * (halfX - 4);
    this.cuboidFaces(faces, shuttleX, 0.16, -14.6, 2.6, 0.5, 1.7, "#1f6fd6", { stroke: "#bfe0ff" });
    this.cuboidFaces(faces, shuttleX, 0.66, -14.6, 1.7, 1.05, 1.3, "#d97706", { stroke: "rgba(0,0,0,.4)" });
    /* empilhadeira animada no corredor central */
    const fx = Math.sin(t / 5200) * (halfX - 5), dir = Math.cos(t / 5200) >= 0 ? 1 : -1;
    const lift = 0.7 + (Math.sin(t / 2600) + 1) / 2 * 2.4;
    this.cuboidFaces(faces, fx, 0.32, 0, 2.5, 0.85, 1.45, "#eab308", { stroke: "rgba(0,0,0,.45)" });
    this.cuboidFaces(faces, fx - dir * 0.45, 1.17, 0, 1.25, 1.05, 1.25, "#243a56", { stroke: "rgba(255,196,0,.75)" });
    this.cuboidFaces(faces, fx + dir * 1.42, 0.1, -0.55, 0.16, 3.6, 0.16, "#94a3b8", {});
    this.cuboidFaces(faces, fx + dir * 1.42, 0.1, 0.55, 0.16, 3.6, 0.16, "#94a3b8", {});
    this.cuboidFaces(faces, fx + dir * 2.05, lift, 0, 1.35, 1.05, 1.25, "#b45309", { stroke: "rgba(0,0,0,.4)" });

    faces.sort((a, b) => a.depth - b.depth);
    faces.forEach((f) => {
      c.globalAlpha = f.alpha;
      c.beginPath(); f.pts.forEach((p, i) => i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y)); c.closePath();
      c.fillStyle = f.fill; c.fill();
      if (f.stroke) { c.strokeStyle = f.stroke; c.lineWidth = 1.1; c.stroke(); }
      c.globalAlpha = 1;
      if (f.id) this.hits.push(f);
    });
    beltZ.forEach((z, i) => this.label("ESTEIRA 0" + (i + 1), -halfX * 0.78, 1.9, z, "#ffc65c", 12));
    this.label("SHUTTLE", shuttleX, 2.35, -14.6, "#bfe0ff", 11);
    this.label("EMPILHADEIRA", fx, 4.35, 0, "#fde047", 11);
    if (this.yMax < 22) this.label("Corte em " + this.yMax.toFixed(1).replace(".", ",") + " m", 0, 0.35 + (this.yMax / 4.4) * 1.72 + 0.7, -14.6, "#7db9ff", 12);
  },
  stepAnim(t) {
    const a = this.anim, k = Math.min(1, (t - a.t0) / a.dur), e = 1 - Math.pow(1 - k, 3);
    ["yaw", "pitch", "zoom", "panX", "panY"].forEach((key) => { this[key] = a.from[key] + (a.to[key] - a.from[key]) * e; });
    if (k >= 1) this.anim = null;
  },
  animateTo(to, durMs = 750) {
    this.anim = { t0: performance.now(), dur: durMs, from: { yaw: this.yaw, pitch: this.pitch, zoom: this.zoom, panX: this.panX, panY: this.panY }, to };
  },
  goView(name) {
    this.view = name;
    const presets = {
      geral: { yaw: -0.62, pitch: 0.66, zoom: 1, panX: 0, panY: 0 },
      corredor: { yaw: -1.35, pitch: 0.34, zoom: 1.55, panX: 0, panY: 30 },
      esteiras: { yaw: -0.25, pitch: 0.55, zoom: 1.5, panX: 0, panY: -90 },
      topo: { yaw: -0.62, pitch: 1.32, zoom: 0.95, panX: 0, panY: 0 },
    };
    this.animateTo(presets[name] || presets.geral);
  },
  zoomBy(factor, cx, cy) {
    const r = this.canvas.getBoundingClientRect();
    cx = cx ?? r.width / 2; cy = cy ?? r.height / 2;
    const next = Math.min(4.5, Math.max(0.45, this.zoom * factor)), real = next / this.zoom;
    this.panX = cx - r.width / 2 - (cx - r.width / 2 - this.panX) * real;
    this.panY = cy - r.height / 2 - (cy - r.height / 2 - this.panY) * real;
    this.zoom = next; this.anim = null;
  },
  flyToMaterial(id) {
    this.refresh(false);
    const s = this.slots.find((x) => x.m && String(mat.id(x.m)) === String(id));
    this.highlightUntil = performance.now() + 6000;
    if (!s) { toast("Material fora da área exibida das prateleiras."); return; }
    if (s.l * 4.4 >= this.yMax) { this.yMax = 22; const y = $("#y-slice"); if (y) { y.value = 22; $("#y-out").textContent = "22,0 m"; } }
    const to = { yaw: -0.62, pitch: 0.62, zoom: 2.35, panX: 0, panY: 0 };
    const p = this.project(s.x, s.y + 0.7, s.z, to);
    const r = this.canvas.getBoundingClientRect();
    to.panX = r.width / 2 - p.x; to.panY = r.height / 2 - p.y;
    this.animateTo(to, 900);
  },
  pickAt(x, y) {
    let best = null;
    this.hits.forEach((f) => { if (pointInPoly(x, y, f.pts) && (!best || f.depth > best.depth)) best = f; });
    return best ? best.id : null;
  },
  bind(wrap) {
    const cv = this.canvas;
    if (this._ro) this._ro.disconnect();
    this._ro = new ResizeObserver(() => this.resize());
    if (wrap) this._ro.observe(wrap);
    cv.onpointerdown = (e) => {
      cv.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      this.anim = null;
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        this.pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, zoom: this.zoom, panX: this.panX, panY: this.panY };
        this.drag = null;
      } else if (this.pointers.size === 1) {
        this.drag = { x: e.offsetX, y: e.offsetY, t: performance.now(), moved: 0, yaw: this.yaw, pitch: this.pitch, panX: this.panX, panY: this.panY };
      }
    };
    cv.onpointermove = (e) => {
      if (!this.pointers.has(e.pointerId)) return;
      this.pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      if (this.pointers.size === 2 && this.pinch) {
        const [a, b] = [...this.pointers.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y), mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const r = cv.getBoundingClientRect();
        const next = Math.min(4.5, Math.max(0.45, this.pinch.zoom * dist / Math.max(1, this.pinch.dist)));
        const real = next / this.pinch.zoom;
        this.panX = (mid.x - r.width / 2) - (this.pinch.mid.x - r.width / 2 - this.pinch.panX) * real;
        this.panY = (mid.y - r.height / 2) - (this.pinch.mid.y - r.height / 2 - this.pinch.panY) * real;
        this.zoom = next;
        if (this.drag) this.drag.moved = 99;
      } else if (this.drag && this.pointers.size === 1) {
        const dx = e.offsetX - this.drag.x, dy = e.offsetY - this.drag.y;
        this.drag.moved = Math.max(this.drag.moved, Math.hypot(dx, dy));
        if (this.mode === "pan" || e.shiftKey) { this.panX = this.drag.panX + dx; this.panY = this.drag.panY + dy; }
        else { this.yaw = this.drag.yaw + dx * 0.008; this.pitch = Math.min(1.35, Math.max(0.12, this.drag.pitch + dy * 0.006)); }
      }
    };
    const up = (e) => {
      const wasPinch = this.pointers.size >= 2;
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) this.pinch = null;
      if (!wasPinch && this.drag && this.drag.moved < 7 && performance.now() - this.drag.t < 450) {
        const now = performance.now();
        if (now - this.lastTap.t < 340 && Math.hypot(e.offsetX - this.lastTap.x, e.offsetY - this.lastTap.y) < 42) {
          this.zoomBy(this.zoom > 1.7 ? 0.5 : 1.9, e.offsetX, e.offsetY);
          this.lastTap = { t: 0, x: 0, y: 0 };
        } else {
          this.lastTap = { t: now, x: e.offsetX, y: e.offsetY };
          const id = this.pickAt(e.offsetX, e.offsetY);
          if (id) { S.selectedMaterialId = id; this.highlightUntil = now + 4000; showMaterialDetail(id, true); }
        }
      }
      if (this.pointers.size === 0) this.drag = null;
      else if (this.pointers.size === 1) { const [p] = [...this.pointers.values()]; this.drag = { x: p.x, y: p.y, t: performance.now(), moved: 99, yaw: this.yaw, pitch: this.pitch, panX: this.panX, panY: this.panY }; }
    };
    cv.onpointerup = up; cv.onpointercancel = up;
    cv.onwheel = (e) => { e.preventDefault(); this.zoomBy(e.deltaY < 0 ? 1.14 : 1 / 1.14, e.offsetX, e.offsetY); };
    cv.ondblclick = (e) => e.preventDefault();
  },
};
function hash(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h; }
function shade(hex, f) {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.min(255, Math.round((n >> 16 & 255) * f)), g = Math.min(255, Math.round((n >> 8 & 255) * f)), b = Math.min(255, Math.round((n & 255) * f));
  return `rgb(${r},${g},${b})`;
}
function pointInPoly(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x, yi = pts[i].y, xj = pts[j].x, yj = pts[j].y;
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/* ================= INDICADORES / KPIs ================= */
function derivedKpis() {
  const totalQty = S.materials.reduce((a, m) => a + mat.qty(m), 0);
  const totalWeight = S.materials.reduce((a, m) => a + mat.weight(m), 0);
  const capacity = Stage.rows * Stage.bays * Stage.levels;
  const occupancy = capacity ? Math.min(100, S.materials.length / capacity * 100) : 0;
  const eqActive = S.equipment.filter((e) => !/inativ|manuten|parado|quebrad/.test(String(eqp.status(e)).toLowerCase())).length;
  const checksDone = S.checklists.filter((c) => /conclu|enviad|submitted|done|complet/.test(String(pick(c, ["status"], "")).toLowerCase())).length;
  const open = S.anomalies.filter((a) => !/resolv|conclu|fechad/.test(anom.status(a)));
  const resolved = S.anomalies.filter((a) => /resolv|conclu|fechad/.test(anom.status(a)));
  const avg = (list, from, to) => {
    const vals = list.map((a) => { const f = new Date(from(a)), t = new Date(to(a)); return isNaN(f) || isNaN(t) ? null : t - f; }).filter((v) => v !== null && v >= 0);
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  };
  const byStatus = {};
  S.materials.forEach((m) => { const s = cap(mat.status(m)); byStatus[s] = (byStatus[s] || 0) + 1; });
  const bySev = {};
  open.forEach((a) => { const s = sevInfo(anom.severity(a)).label; bySev[s] = (bySev[s] || 0) + 1; });
  const moveTypes = {};
  S.movements.forEach((mv) => { const t = cap(pick(mv, ["type", "tipo"], "Movimentação")); moveTypes[t] = (moveTypes[t] || 0) + 1; });
  return { totalQty, totalWeight, capacity, occupancy, eqActive, checksDone, open, resolved, byStatus, bySev, moveTypes,
    avgAccept: avg(S.anomalies, anom.created, anom.accepted), avgResolve: avg(resolved, anom.created, anom.resolved) };
}
function serverKpiCards() {
  if (!S.kpis || typeof S.kpis !== "object") return "";
  const labels = { occupancy: "Ocupação", ocupacao: "Ocupação", totalMaterials: "Materiais", materials: "Materiais", totalBoxes: "Caixas", boxes: "Caixas", totalWeight: "Peso total (kg)", weight: "Peso (kg)", movements: "Movimentações", movementsToday: "Movimentações hoje", equipment: "Equipamentos", equipmentActive: "Equipamentos ativos", checklists: "Checklists", checklistsDone: "Checklists concluídos", anomalies: "Anomalias", openAnomalies: "Anomalias abertas", avgAcceptMinutes: "Aceite médio (min)", avgResolveMinutes: "Resolução média (min)" };
  const entries = Object.entries(S.kpis).filter(([k, v]) => labels[k] && (typeof v === "number" || typeof v === "string"));
  if (!entries.length) return "";
  return `<h2 style="margin:22px 0 12px">Indicadores do servidor</h2><div class="kpi-grid">${entries.map(([k, v], i) => `
    <div class="kpi ${["cyan", "green", "violet", ""][i % 4]}"><div class="lbl">${esc(labels[k])}</div>
    <div class="val">${esc(typeof v === "number" ? fmtN(v) : v)}${/occup/.test(k) && typeof v === "number" && v <= 100 ? "%" : ""}</div></div>`).join("")}</div>`;
}
const bars = (obj, emptyMsg) => {
  const entries = Object.entries(obj).sort((a, b) => b[1] - a[1]);
  if (!entries.length) return `<p class="muted small">${esc(emptyMsg)}</p>`;
  const max = Math.max(...entries.map((e) => e[1]), 1);
  return entries.map(([label, val]) => `<div class="bar-row"><span>${esc(label)}</span><div class="bar" role="img" aria-label="${esc(label)}: ${val}"><i style="width:${Math.round(val / max * 100)}%"></i></div><b>${fmtN(val)}</b></div>`).join("");
};
function viewKpis(v) {
  const k = derivedKpis();
  const occ = Math.round(k.occupancy);
  const donut = (pct) => {
    const r = 52, circ = 2 * Math.PI * r;
    return `<svg width="132" height="132" viewBox="0 0 132 132" role="img" aria-label="Ocupação de ${pct}%">
      <circle cx="66" cy="66" r="${r}" fill="none" stroke="rgba(120,170,255,.18)" stroke-width="15"/>
      <circle cx="66" cy="66" r="${r}" fill="none" stroke="url(#g1)" stroke-width="15" stroke-linecap="round"
        stroke-dasharray="${circ}" stroke-dashoffset="${circ * (1 - pct / 100)}" transform="rotate(-90 66 66)"/>
      <defs><linearGradient id="g1"><stop offset="0" stop-color="#63b3ff"/><stop offset="1" stop-color="#1f6fd6"/></linearGradient></defs>
      <text x="66" y="64" text-anchor="middle" fill="#e8f1fc" font-size="27" font-weight="800">${pct}%</text>
      <text x="66" y="85" text-anchor="middle" fill="#93a9c4" font-size="11">ocupado</text></svg>`;
  };
  v.innerHTML = `${pageHead("Indicadores", "Visão de gestão do armazém, atualizada automaticamente a cada 5 segundos.",
    `<button class="btn sm" onclick="refreshNow(this)">↻ Atualizar agora</button>`)}
  <div class="kpi-grid">
    <div class="kpi"><div class="lbl">📦 Materiais</div><div class="val">${fmtN(S.materials.length)}</div><div class="sub">${fmtN(k.totalQty)} unidades em estoque</div></div>
    <div class="kpi cyan"><div class="lbl">🏭 Ocupação</div><div class="val">${occ}%</div><div class="sub">${fmtN(S.materials.length)} de ${fmtN(k.capacity)} posições</div></div>
    <div class="kpi green"><div class="lbl">⚖️ Peso total</div><div class="val">${fmtN(k.totalWeight)} kg</div><div class="sub">somando os materiais cadastrados</div></div>
    <div class="kpi violet"><div class="lbl">🔁 Movimentações</div><div class="val">${fmtN(S.movements.length)}</div><div class="sub">registros recentes</div></div>
    <div class="kpi cyan"><div class="lbl">🚜 Equipamentos</div><div class="val">${fmtN(k.eqActive)}/${fmtN(S.equipment.length)}</div><div class="sub">ativos / total</div></div>
    <div class="kpi green"><div class="lbl">✅ Checklists</div><div class="val">${fmtN(k.checksDone)}/${fmtN(S.checklists.length)}</div><div class="sub">concluídos / total</div></div>
    <div class="kpi red"><div class="lbl">🚨 Anomalias abertas</div><div class="val">${fmtN(k.open.length)}</div><div class="sub">${fmtN(k.resolved.length)} resolvidas</div></div>
    <div class="kpi"><div class="lbl">⏱️ Aceite médio</div><div class="val" style="font-size:1.35rem;padding-top:6px">${k.avgAccept === null ? "—" : dur(k.avgAccept)}</div><div class="sub">do registro ao aceite</div></div>
    <div class="kpi"><div class="lbl">🏁 Resolução média</div><div class="val" style="font-size:1.35rem;padding-top:6px">${k.avgResolve === null ? "—" : dur(k.avgResolve)}</div><div class="sub">do registro à resolução</div></div>
  </div>
  ${serverKpiCards()}
  <div class="charts">
    <section class="card"><h2>Ocupação das prateleiras</h2>
      <div class="donut-wrap" style="margin-top:14px">${donut(occ)}
      <div class="legend">
        <span><i style="background:#d97706"></i>Posições com material: <b>${fmtN(S.materials.length)}</b></span>
        <span><i style="background:#526b8c"></i>Posições livres: <b>${fmtN(Math.max(0, k.capacity - S.materials.length))}</b></span>
        <span class="muted small">Capacidade visual: ${Stage.rows} fileiras × ${Stage.bays} vãos × ${Stage.levels} níveis.</span>
      </div></div></section>
    <section class="card"><h2>Materiais por status</h2><div style="margin-top:8px">${bars(k.byStatus, "Nenhum material cadastrado ainda.")}</div></section>
    <section class="card"><h2>Anomalias abertas por gravidade</h2><div style="margin-top:8px">${bars(k.bySev, "Nenhuma anomalia aberta. 🎉")}</div></section>
    <section class="card"><h2>Movimentações por tipo</h2><div style="margin-top:8px">${bars(k.moveTypes, "Nenhuma movimentação registrada ainda.")}</div></section>
  </div>
  <section class="card" style="margin-top:12px"><div class="row"><h2 class="grow">Movimentações recentes</h2>
    <button class="btn sm" onclick="goGestao('movimentacoes')">Registrar movimentação</button></div>
    ${S.movements.length ? `<div class="table-wrap" style="margin-top:10px"><table><thead><tr><th>Quando</th><th>Tipo</th><th>Material</th><th>Qtd.</th><th>De → Para</th></tr></thead><tbody>
      ${S.movements.slice(0, 12).map((mv) => `<tr><td>${esc(fmtDate(pick(mv, ["createdAt", "created_at"])))}</td>
        <td>${pill({ label: cap(pick(mv, ["type", "tipo"], "Movimentação")), cls: "info" })}</td>
        <td>${esc(pick(mv, ["materialName", "materialCode", "materialId", "material"], "—"))}</td>
        <td>${fmtN(pick(mv, ["quantity", "quantidade", "qty"], 0))}</td>
        <td>${esc([pick(mv, ["from", "de", "fromAddress", "origem"]), pick(mv, ["to", "para", "toAddress", "destino"])].filter(Boolean).join(" → ") || "—")}</td></tr>`).join("")}
      </tbody></table></div>`
    : `<div class="empty" style="margin-top:12px"><div class="big">🔁</div>Nenhuma movimentação registrada ainda.</div>`}
  </section>`;
}
async function refreshNow(btn) {
  if (btn) { btn.disabled = true; btn.textContent = "Atualizando…"; }
  await loadBootstrap(false); render();
}

/* ================= CHECKLISTS ================= */
const checkItems = (c) => arr(pick(c, ["items", "itens", "questions", "perguntas"], []));
const checkStatus = (c) => String(pick(c, ["status", "situacao"], "pendente")).toLowerCase();
const checkDone = (c) => /conclu|enviad|submitted|done|complet/.test(checkStatus(c));
function viewChecklists(v) {
  const list = S.checklists.filter((c) => S.checkFilter === "todos" || (S.checkFilter === "pendentes" ? !checkDone(c) : checkDone(c)));
  v.innerHTML = `${pageHead("Checklists", "Inspeções de equipamentos e áreas. Preencha item a item e envie.",
    isManager() ? `<button class="btn primary" onclick="openChecklistForm()">➕ Novo checklist</button>` : "")}
  <div class="toolbar"><div class="seg" role="group" aria-label="Filtrar checklists">
    ${[["todos", "Todos"], ["pendentes", "Pendentes"], ["concluidos", "Concluídos"]].map(([id, l]) => `<button type="button" data-cf="${id}" aria-pressed="${S.checkFilter === id}">${l}</button>`).join("")}
  </div>
  ${canRespond() ? `<button class="btn" onclick="openChecklistReports()">📋 Relatórios / não conformidades</button>` : ""}</div>
  ${list.length ? `<div class="list">${list.map((c) => {
    const items = checkItems(c);
    const answered = items.filter((i) => pick(i, ["answer", "resposta", "status", "ok"], "") !== "").length;
    const notOk = items.filter((i) => /nao|não|nok|false|reprov/.test(String(pick(i, ["answer", "resposta", "status", "ok"], "")).toLowerCase())).length;
    return `<article class="item">
      <div class="row"><span style="font-size:1.4rem" aria-hidden="true">${checkDone(c) ? "✅" : "📝"}</span>
        <div class="grow"><h3>${esc(pick(c, ["title", "titulo", "name", "nome"], "Checklist"))}</h3>
        <p class="muted small">${esc([pick(c, ["equipmentName", "equipment", "equipamento", "area", "sector", "setor"]), pick(c, ["assignedToName", "responsibleName", "responsavel"]) && "Responsável: " + pick(c, ["assignedToName", "responsibleName", "responsavel"])].filter(Boolean).join(" · "))}</p></div>
        ${pill(statusInfo(checkStatus(c)))}
      </div>
      <div class="meta">
        <span class="pill">${items.length} itens</span>
        ${answered ? `<span class="pill info">${answered} respondidos</span>` : ""}
        ${notOk ? `<span class="pill bad">⚠️ ${notOk} não conforme(s)</span>` : ""}
        ${pick(c, ["dueAt", "prazo", "scheduledAt"]) ? `<span class="pill warn">Prazo: ${esc(fmtDate(pick(c, ["dueAt", "prazo", "scheduledAt"])))}</span>` : ""}
        ${pick(c, ["submittedAt", "enviadoEm", "completedAt"]) ? `<span class="pill ok">Enviado em ${esc(fmtDate(pick(c, ["submittedAt", "enviadoEm", "completedAt"])))}</span>` : ""}
      </div>
      <div class="row" style="margin-top:14px">
        <button class="btn ${checkDone(c) ? "" : "primary"} sm" onclick="openChecklistFill('${esc(pick(c, ["id", "_id"]))}')">${checkDone(c) ? "👀 Ver respostas" : "✏️ Preencher"}</button>
      </div></article>`;
  }).join("")}</div>`
  : `<div class="empty"><div class="big">✅</div><b>Nenhum checklist ${S.checkFilter === "todos" ? "criado" : "neste filtro"}.</b>
     <p class="small" style="margin-top:6px">${isManager() ? "Crie o primeiro checklist de inspeção para a equipe." : "Quando o gestor criar um checklist, ele aparece aqui."}</p>
     ${isManager() ? `<button class="btn primary" style="margin-top:14px" onclick="openChecklistForm()">➕ Novo checklist</button>` : ""}</div>`}`;
  $$("[data-cf]").forEach((b) => b.addEventListener("click", () => { S.checkFilter = b.dataset.cf; renderView(false); }));
}
function openChecklistFill(id) {
  const c = S.checklists.find((x) => String(pick(x, ["id", "_id"])) === String(id));
  if (!c) return;
  const items = checkItems(c), done = checkDone(c);
  const answers = items.map((i) => {
    const a = String(pick(i, ["answer", "resposta", "status"], "")).toLowerCase();
    return { ok: i.ok === true || /^(ok|sim|true|conforme)$/.test(a) ? true : i.ok === false || /nao|não|nok|false|reprov/.test(a) ? false : null,
             note: pick(i, ["note", "observacao", "observation", "comment", "comentario"]) };
  });
  openModal(`${sheetHead(pick(c, ["title", "titulo", "name", "nome"], "Checklist"),
    [pick(c, ["equipmentName", "equipment", "equipamento", "area"]), done ? "Já enviado — somente leitura" : "Marque cada item como OK ou Não OK"].filter(Boolean).join(" · "))}
    <div id="check-items">${items.length ? items.map((i, idx) => `
      <div class="check-item" data-idx="${idx}">
        <p class="q">${idx + 1}. ${esc(pick(i, ["label", "text", "texto", "question", "pergunta", "name", "nome"], "Item " + (idx + 1)))}</p>
        <div class="okno" role="group" aria-label="Resposta do item ${idx + 1}">
          <button type="button" data-ok="1" class="${answers[idx].ok === true ? "sel-ok" : ""}" ${done ? "disabled" : ""}>✓ OK</button>
          <button type="button" data-ok="0" class="${answers[idx].ok === false ? "sel-no" : ""}" ${done ? "disabled" : ""}>✕ Não OK</button>
        </div>
        <input class="inp" data-note placeholder="Observação (opcional)" value="${esc(answers[idx].note)}" ${done ? "disabled" : ""} aria-label="Observação do item ${idx + 1}">
      </div>`).join("") : `<div class="empty">Este checklist não tem itens.</div>`}</div>
    ${done ? `<button class="btn" style="width:100%" onclick="closeModal()">Fechar</button>`
      : `<div id="check-err"></div><button class="btn primary" style="width:100%" id="check-submit">Enviar checklist</button>`}`, "Preencher checklist");
  $$("#check-items .check-item").forEach((el) => {
    const idx = Number(el.dataset.idx);
    $$("[data-ok]", el).forEach((b) => b.addEventListener("click", () => {
      answers[idx].ok = b.dataset.ok === "1";
      $$("[data-ok]", el).forEach((x) => x.className = x === b ? (answers[idx].ok ? "sel-ok" : "sel-no") : "");
    }));
    $("[data-note]", el).addEventListener("input", (e) => { answers[idx].note = e.target.value; });
  });
  const submit = $("#check-submit");
  if (submit) submit.addEventListener("click", async () => {
    const missing = answers.findIndex((a) => a.ok === null);
    if (missing >= 0) { $("#check-err").innerHTML = `<div class="alert warn">Responda o item ${missing + 1} antes de enviar.</div>`; return; }
    submit.disabled = true; submit.textContent = "Enviando…";
    const payloadItems = items.map((i, idx) => ({ itemId: pick(i, ["id", "_id", "itemId"], idx), id: pick(i, ["id", "_id", "itemId"], idx), label: pick(i, ["label", "text", "texto", "question", "pergunta", "name", "nome"]), ok: answers[idx].ok, answer: answers[idx].ok ? "ok" : "nao_ok", note: answers[idx].note || "" }));
    try {
      await api("/api/checklists/" + encodeURIComponent(id) + "/submit", { method: "POST", body: { items: payloadItems, answers: payloadItems } });
      closeModal(); toast("Checklist enviado. Obrigado!");
      await loadBootstrap(true); render();
    } catch (e) { submit.disabled = false; submit.textContent = "Enviar checklist"; $("#check-err").innerHTML = `<div class="alert err">${esc(e.message)}</div>`; }
  });
}
function openChecklistForm() {
  const equipmentOptions = S.equipment.map((e) => `<option value="${esc(eqp.id(e))}">${esc([eqp.code(e), eqp.name(e)].filter(Boolean).join(" · "))}</option>`).join("");
  openModal(`${sheetHead("Novo checklist", "Um item de inspeção por linha.")}
  <form id="f-checklist">
    <label class="f"><span>Título</span><input class="inp" name="title" required placeholder="Ex.: Inspeção diária da empilhadeira 01"></label>
    <div class="grid2">
      <label class="f"><span>Equipamento</span><select class="inp" name="equipmentId" required>
        <option value="">Selecione o equipamento</option>${equipmentOptions}
      </select></label>
      <label class="f"><span>Prazo (opcional)</span><input class="inp" name="dueAt" type="datetime-local"></label>
    </div>
    <label class="f"><span>Itens de inspeção (um por linha)</span>
      <textarea class="inp" name="items" required placeholder="Freios funcionando&#10;Pneus em bom estado&#10;Buzina e luzes OK&#10;Sem vazamentos"></textarea></label>
    <div id="check-form-err"></div>
    <button class="btn primary" style="width:100%">Criar checklist</button>
  </form>`, "Novo checklist");
  $("#f-checklist").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const items = String(fd.get("items")).split("\n").map((s) => s.trim()).filter(Boolean).map((label) => ({ label }));
    if (!items.length) { $("#check-form-err").innerHTML = `<div class="alert warn">Informe pelo menos um item.</div>`; return; }
    try {
      const equipmentId = String(fd.get("equipmentId") || "").trim();
      if (!equipmentId) { $("#check-form-err").innerHTML = `<div class="alert warn">Selecione o equipamento.</div>`; return; }
      await api("/api/checklists", { method: "POST", body: { title: fd.get("title").trim(), equipmentId, dueAt: fd.get("dueAt") || null, items } });
      closeModal(); toast("Checklist criado."); await loadBootstrap(true); render();
    } catch (err) { $("#check-form-err").innerHTML = `<div class="alert err">${esc(err.message)}</div>`; }
  });
}
async function openChecklistReports() {
  openModal(`${sheetHead("Relatórios de checklists", "Não conformidades para o gestor acompanhar.")}<div style="text-align:center;padding:26px"><div class="spinner"></div></div>`, "Relatórios");
  try {
    const d = await api("/api/checklists/reports");
    const reports = arr(d.reports || d.checklists || d);
    const nonConf = arr(d.nonConformities || d.naoConformidades);
    const localNC = [];
    S.checklists.forEach((c) => checkItems(c).forEach((i) => {
      const a = String(pick(i, ["answer", "resposta", "status"], "")).toLowerCase();
      if (i.ok === false || /nao|não|nok|reprov/.test(a)) localNC.push({ checklist: pick(c, ["title", "titulo", "name"], "Checklist"), item: pick(i, ["label", "text", "texto", "name"], "Item"), note: pick(i, ["note", "observacao"]) });
    }));
    const nc = nonConf.length ? nonConf.map((n) => ({ checklist: pick(n, ["checklistTitle", "checklist", "title"], "Checklist"), item: pick(n, ["itemLabel", "item", "label"], "Item"), note: pick(n, ["note", "observacao"]) })) : localNC;
    openModal(`${sheetHead("Relatórios de checklists", "Não conformidades para o gestor acompanhar.")}
      <h3 style="margin-bottom:10px">⚠️ Não conformidades (${nc.length})</h3>
      ${nc.length ? `<div class="list">${nc.map((n) => `<div class="item" style="padding:13px"><b>${esc(n.item)}</b>
        <p class="muted small">${esc(n.checklist)}${n.note ? " · " + esc(n.note) : ""}</p></div>`).join("")}</div>`
        : `<div class="empty"><div class="big">🎉</div>Nenhuma não conformidade registrada.</div>`}
      <h3 style="margin:20px 0 10px">Envios recentes</h3>
      ${reports.length ? `<div class="table-wrap"><table><thead><tr><th>Checklist</th><th>Status</th><th>Enviado em</th></tr></thead><tbody>
        ${reports.slice(0, 20).map((r) => `<tr><td>${esc(pick(r, ["title", "titulo", "checklistTitle", "name"], "Checklist"))}</td>
          <td>${pill(statusInfo(pick(r, ["status"], "—")))}</td><td>${esc(fmtDate(pick(r, ["submittedAt", "completedAt", "createdAt"])))}</td></tr>`).join("")}
        </tbody></table></div>`
        : `<p class="muted small">Nenhum relatório retornado pelo servidor ainda.</p>`}
      <button class="btn" style="width:100%;margin-top:16px" onclick="closeModal()">Fechar</button>`, "Relatórios");
  } catch (e) {
    openModal(`${sheetHead("Relatórios de checklists")}<div class="alert err">${esc(e.message)}</div>
      <button class="btn" style="width:100%" onclick="closeModal()">Fechar</button>`, "Relatórios");
  }
}

/* ================= ANOMALIAS ================= */
const anomStage = (a) => {
  const s = anom.status(a);
  if (/resolv|conclu|fechad/.test(s)) return "resolvida";
  if (/andamento|progress|iniciad|started/.test(s)) return "andamento";
  if (/aceit|accepted/.test(s)) return "aceita";
  return "aberta";
};
function viewAnomalies(v) {
  const f = S.anomFilter;
  const list = S.anomalies.filter((a) => {
    if (f.status !== "todas" && anomStage(a) !== f.status) return false;
    if (f.q && ![anom.title(a), anom.desc(a), anom.category(a), anom.location(a)].join(" ").toLowerCase().includes(f.q.toLowerCase())) return false;
    return true;
  }).sort((a, b) => new Date(anom.created(b) || 0) - new Date(anom.created(a) || 0));
  v.innerHTML = `${pageHead("Anomalias", "Registre problemas e acompanhe o tempo até o aceite e a resolução.",
    `<button class="btn primary" onclick="openAnomalyForm()">🚨 Registrar anomalia</button>`)}
  <div class="toolbar">
    <input class="inp" id="anom-q" type="search" placeholder="🔎 Buscar anomalia…" value="${esc(f.q)}" aria-label="Buscar anomalia">
    <div class="seg" role="group" aria-label="Filtrar por situação">
      ${[["todas", "Todas"], ["aberta", "Aguardando aceite"], ["aceita", "Aceitas"], ["andamento", "Em andamento"], ["resolvida", "Resolvidas"]].map(([id, l]) => `<button type="button" data-af="${id}" aria-pressed="${f.status === id}">${l}</button>`).join("")}
    </div>
  </div>
  ${list.length ? `<div class="list">${list.map(anomalyCard).join("")}</div>`
  : `<div class="empty"><div class="big">🚨</div><b>Nenhuma anomalia ${f.status === "todas" && !f.q ? "registrada" : "neste filtro"}.</b>
     <p class="small" style="margin:6px 0 14px">Viu algo errado no armazém? Registre para o responsável aceitar e resolver.</p>
     <button class="btn primary" onclick="openAnomalyForm()">🚨 Registrar anomalia</button></div>`}`;
  $$("[data-af]").forEach((b) => b.addEventListener("click", () => { S.anomFilter.status = b.dataset.af; renderView(false); }));
  const q = $("#anom-q");
  q.addEventListener("input", () => { S.anomFilter.q = q.value; const pos = q.selectionStart; renderView(true); const nq = $("#anom-q"); if (nq) { nq.focus(); nq.setSelectionRange(pos, pos); } });
  tickTimers();
}
function anomalyCard(a) {
  const stage = anomStage(a), created = anom.created(a);
  const waiting = stage === "aberta";
  const acceptMs = anom.accepted(a) && created ? new Date(anom.accepted(a)) - new Date(created) : null;
  const resolveMs = anom.resolved(a) && created ? new Date(anom.resolved(a)) - new Date(created) : null;
  return `<article class="item">
    <div class="row"><span style="font-size:1.4rem" aria-hidden="true">${stage === "resolvida" ? "✅" : waiting ? "⏳" : "🛠️"}</span>
      <div class="grow"><h3>${esc(anom.title(a))}</h3>
      <p class="muted small">${esc([anom.category(a), anom.location(a)].filter(Boolean).join(" · "))}</p></div>
      ${pill(sevInfo(anom.severity(a)))} ${pill(statusInfo(anom.status(a)))}
    </div>
    ${anom.desc(a) ? `<p style="margin-top:10px">${esc(anom.desc(a))}</p>` : ""}
    ${waiting && created ? `<div style="margin-top:12px"><span class="tiny">AGUARDANDO ACEITE HÁ</span>
      <div class="timer" data-timer-from="${esc(created)}">--:--:--</div></div>` : ""}
    <dl class="kv">
      <dt>Registrada</dt><dd>${esc(fmtDate(created))}${anom.reporter(a) ? " por " + esc(anom.reporter(a)) : ""}</dd>
      ${anom.assignee(a) ? `<dt>Responsável</dt><dd>${esc(anom.assignee(a))}</dd>` : ""}
      ${acceptMs !== null && acceptMs >= 0 ? `<dt>Tempo até aceite</dt><dd>${dur(acceptMs)}</dd>` : ""}
      ${anom.started(a) ? `<dt>Iniciada</dt><dd>${esc(fmtDate(anom.started(a)))}</dd>` : ""}
      ${resolveMs !== null && resolveMs >= 0 ? `<dt>Tempo até resolução</dt><dd>${dur(resolveMs)}</dd>` : ""}
      ${anom.cause(a) ? `<dt>Causa</dt><dd>${esc(anom.cause(a))}</dd>` : ""}
      ${anom.action(a) ? `<dt>Ação tomada</dt><dd>${esc(anom.action(a))}</dd>` : ""}
    </dl>
    ${anom.events(a).length ? `<ul class="events">${anom.events(a).map((ev) => `<li><b>${esc(cap(pick(ev, ["type", "tipo", "action", "acao", "status"], "Evento")))}</b>
      ${pick(ev, ["message", "mensagem", "note", "observacao", "description", "descricao"]) ? " — " + esc(pick(ev, ["message", "mensagem", "note", "observacao", "description", "descricao"])) : ""}
      <br><span class="tiny">${esc(fmtDate(pick(ev, ["createdAt", "created_at", "at"])))}</span></li>`).join("")}</ul>` : ""}
    <div class="row" style="margin-top:14px">
      ${stage === "aberta" && canRespond() ? `<button class="btn primary sm" onclick="anomalyAction('${esc(anom.id(a))}','accept')">✋ Aceitar</button>` : ""}
      ${stage === "aceita" && canRespond() ? `<button class="btn primary sm" onclick="anomalyAction('${esc(anom.id(a))}','start')">▶️ Iniciar atendimento</button>` : ""}
      ${(stage === "andamento" || stage === "aceita") && canRespond() ? `<button class="btn cyan sm" onclick="openResolveForm('${esc(anom.id(a))}')">✅ Resolver</button>` : ""}
      ${stage === "aberta" && isManager() ? `<button class="btn sm" onclick="openResolveForm('${esc(anom.id(a))}')">✅ Resolver direto</button>` : ""}
    </div></article>`;
}
function tickTimers() {
  $$("[data-timer-from]").forEach((el) => {
    const from = new Date(el.dataset.timerFrom);
    if (isNaN(from)) return;
    const ms = Date.now() - from;
    el.textContent = dur(ms);
    el.classList.toggle("late", ms > 30 * 60 * 1000);
  });
}
setInterval(tickTimers, 1000);
async function anomalyAction(id, action) {
  try {
    await api("/api/anomalies/" + encodeURIComponent(id) + "/" + action, { method: "POST", body: {} });
    toast(action === "accept" ? "Anomalia aceita. Bom atendimento!" : "Atendimento iniciado.");
    await loadBootstrap(true); render();
  } catch (e) { toast(e.message); }
}
function openResolveForm(id) {
  openModal(`${sheetHead("Resolver anomalia", "Registre a causa e a ação tomada para fechar o histórico.")}
  <form id="f-resolve">
    <label class="f"><span>Causa do problema</span><textarea class="inp" name="cause" required placeholder="O que causou a anomalia?"></textarea></label>
    <label class="f"><span>Ação tomada</span><textarea class="inp" name="action" required placeholder="O que foi feito para resolver?"></textarea></label>
    <div id="resolve-err"></div>
    <button class="btn primary" style="width:100%">✅ Marcar como resolvida</button>
  </form>`, "Resolver anomalia");
  $("#f-resolve").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api("/api/anomalies/" + encodeURIComponent(id) + "/resolve", { method: "POST", body: { cause: fd.get("cause").trim(), action: fd.get("action").trim() } });
      closeModal(); toast("Anomalia resolvida. 🎉"); await loadBootstrap(true); render();
    } catch (err) { $("#resolve-err").innerHTML = `<div class="alert err">${esc(err.message)}</div>`; }
  });
}
function openAnomalyForm() {
  openModal(`${sheetHead("Registrar anomalia", "O cronômetro de aceite começa assim que você enviar.")}
  <form id="f-anomaly">
    <label class="f"><span>Título</span><input class="inp" name="title" required placeholder="Ex.: Caixa danificada na fileira B"></label>
    <div class="grid2">
      <label class="f"><span>Categoria</span><select class="inp" name="category">
        <option value="estoque">Estoque</option><option value="equipamento">Equipamento</option>
        <option value="seguranca">Segurança</option><option value="estrutura">Estrutura</option>
        <option value="processo">Processo</option><option value="outro">Outro</option></select></label>
      <label class="f"><span>Gravidade</span><select class="inp" name="severity">
        <option value="baixa">Baixa</option><option value="media" selected>Média</option>
        <option value="alta">Alta</option><option value="critica">Crítica</option></select></label>
    </div>
    <label class="f"><span>Local</span><input class="inp" name="location" placeholder="Ex.: Fileira B, vão 04, nível 2"></label>
    <label class="f"><span>Descrição</span><textarea class="inp" name="description" placeholder="Descreva o que aconteceu…"></textarea></label>
    <div id="anomaly-err"></div>
    <button class="btn primary" style="width:100%">🚨 Registrar e iniciar cronômetro</button>
  </form>`, "Registrar anomalia");
  $("#f-anomaly").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api("/api/anomalies", { method: "POST", body: { title: fd.get("title").trim(), category: fd.get("category"), severity: fd.get("severity"), location: fd.get("location").trim(), description: fd.get("description").trim() } });
      closeModal(); toast("Anomalia registrada. Cronômetro rodando. ⏱️");
      S.tab = "anomalias"; await loadBootstrap(true); render();
    } catch (err) { $("#anomaly-err").innerHTML = `<div class="alert err">${esc(err.message)}</div>`; }
  });
}

/* ================= GESTÃO ================= */
function viewGestao(v) {
  const secs = [["materiais", "📦 Materiais"], ["equipamentos", "🚜 Equipamentos"], ["movimentacoes", "🔁 Movimentações"]];
  if (isManager()) secs.push(["importar", "📥 Importar CSV"], ["equipe", "👥 Equipe e convites"], ["demo", "🧪 Demonstração"]);
  if (!secs.some(([id]) => id === S.gestaoSec)) S.gestaoSec = "materiais";
  v.innerHTML = `${pageHead("Gestão", isManager() ? "Cadastros, importação e equipe da empresa." : "Consulte materiais e equipamentos e registre movimentações.")}
  <div class="toolbar"><div class="seg" role="group" aria-label="Seções de gestão">
    ${secs.map(([id, l]) => `<button type="button" data-gs="${id}" aria-pressed="${S.gestaoSec === id}">${l}</button>`).join("")}
  </div></div><div id="gestao-body"></div>`;
  $$("[data-gs]").forEach((b) => b.addEventListener("click", () => { S.gestaoSec = b.dataset.gs; renderView(false); }));
  ({ materiais: gestaoMateriais, equipamentos: gestaoEquipamentos, movimentacoes: gestaoMovimentacoes,
     importar: gestaoImportar, equipe: gestaoEquipe, demo: gestaoDemo }[S.gestaoSec] || gestaoMateriais)($("#gestao-body"));
}
function gestaoMateriais(el) {
  el.innerHTML = `<div class="toolbar">
      <input class="inp" id="mat-q" type="search" placeholder="🔎 Buscar código, nome, lote, endereço…" aria-label="Buscar material">
      ${isManager() ? `<button class="btn primary" onclick="openMaterialForm()">➕ Novo material</button>` : ""}
    </div><div id="mat-list"></div>`;
  const draw = () => {
    const q = ($("#mat-q").value || "").toLowerCase();
    const list = S.materials.filter((m) => !q || [mat.code(m), mat.name(m), mat.lot(m), mat.address(m)].join(" ").toLowerCase().includes(q));
    $("#mat-list").innerHTML = list.length ? `<div class="list">${list.map((m) => `<article class="item">
      <div class="row"><span style="font-size:1.35rem" aria-hidden="true">📦</span>
        <div class="grow"><h3>${esc(mat.name(m))}</h3><p class="muted small">${esc(mat.code(m) || "Sem código")}${mat.lot(m) ? " · Lote " + esc(mat.lot(m)) : ""}</p></div>
        ${pill(statusInfo(mat.status(m)))}</div>
      <div class="meta"><span class="pill">Qtd.: ${fmtN(mat.qty(m))}</span>
        ${mat.weight(m) ? `<span class="pill">${fmtN(mat.weight(m))} kg</span>` : ""}
        ${mat.address(m) ? `<span class="pill info">📍 ${esc(mat.address(m))}</span>` : ""}
        ${mat.expiry(m) ? `<span class="pill warn">Validade: ${esc(fmtDay(mat.expiry(m)))}</span>` : ""}</div>
      <div class="row" style="margin-top:13px">
        <button class="btn sm" onclick="S.tab='sinotico';S.selectedMaterialId='${esc(mat.id(m))}';render();setTimeout(()=>focusMaterial('${esc(mat.id(m))}'),60)">🎯 Ver no sinótico</button>
        ${isManager() ? `<button class="btn sm" onclick="openMaterialForm('${esc(mat.id(m))}')">✏️ Editar</button>
        <button class="btn sm danger" onclick="deleteRecord('materials','${esc(mat.id(m))}','${esc(mat.name(m)).replace(/'/g, "")}')">🗑️ Excluir</button>` : ""}
      </div></article>`).join("")}</div>`
    : `<div class="empty"><div class="big">📦</div><b>Nenhum material ${q ? "encontrado" : "cadastrado"}.</b>
       ${isManager() && !q ? `<p class="small" style="margin:6px 0 14px">Cadastre manualmente ou importe um CSV.</p><button class="btn primary" onclick="openMaterialForm()">➕ Novo material</button>` : ""}</div>`;
  };
  $("#mat-q").addEventListener("input", draw); draw();
}
function openMaterialForm(id) {
  const m = id ? S.materials.find((x) => String(mat.id(x)) === String(id)) : null;
  const val = (fn) => m ? esc(fn(m)) : "";
  openModal(`${sheetHead(m ? "Editar material" : "Novo material", "O endereço define a posição na prateleira (ex.: B-04-2 = fileira B, vão 4, nível 2).")}
  <form id="f-material">
    <div class="grid2">
      <label class="f"><span>Código</span><input class="inp" name="code" required value="${val(mat.code)}" placeholder="Ex.: SKU-1001"></label>
      <label class="f"><span>Nome</span><input class="inp" name="name" required value="${val(mat.name)}" placeholder="Nome do material"></label>
      <label class="f"><span>Lote</span><input class="inp" name="lot" value="${val(mat.lot)}" placeholder="Ex.: L2026-08"></label>
      <label class="f"><span>Endereço</span><input class="inp" name="address" value="${val(mat.address)}" placeholder="Ex.: B-04-2"></label>
      <label class="f"><span>Quantidade</span><input class="inp" name="quantity" type="number" min="0" step="any" value="${m ? mat.qty(m) : 0}"></label>
      <label class="f"><span>Peso total (kg)</span><input class="inp" name="weight" type="number" min="0" step="any" value="${m ? mat.weight(m) : 0}"></label>
      <label class="f"><span>Status</span><select class="inp" name="status">
        ${["ativo", "quarentena", "bloqueado", "vencido", "danificado"].map((s) => `<option value="${s}" ${m && String(mat.status(m)).toLowerCase() === s ? "selected" : ""}>${cap(s)}</option>`).join("")}
      </select></label>
      <label class="f"><span>Validade</span><input class="inp" name="expiry" type="date" value="${m && mat.expiry(m) ? esc(String(mat.expiry(m)).slice(0, 10)) : ""}"></label>
    </div>
    <div id="mat-err"></div>
    <button class="btn primary" style="width:100%">${m ? "Salvar alterações" : "Cadastrar material"}</button>
  </form>`, m ? "Editar material" : "Novo material");
  $("#f-material").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const body = { code: fd.get("code").trim(), name: fd.get("name").trim(), lot: fd.get("lot").trim(), address: fd.get("address").trim(),
      quantity: num(fd.get("quantity")), totalWeightKg: num(fd.get("weight")), weight: num(fd.get("weight")), status: fd.get("status"), expiry: fd.get("expiry") || null };
    try {
      if (m) await api("/api/materials/" + encodeURIComponent(id), { method: "PATCH", body });
      else await api("/api/materials", { method: "POST", body });
      closeModal(); toast(m ? "Material atualizado." : "Material cadastrado.");
      await loadBootstrap(true); render();
    } catch (err) {
      if (err.status === 404 || err.status === 405) { /* backend pode usar PUT */
        try { await api("/api/materials/" + encodeURIComponent(id), { method: "PUT", body }); closeModal(); toast("Material atualizado."); await loadBootstrap(true); render(); return; } catch (e2) { err = e2; }
      }
      $("#mat-err").innerHTML = `<div class="alert err">${esc(err.message)}</div>`;
    }
  });
}
function gestaoEquipamentos(el) {
  el.innerHTML = `<div class="toolbar">
      <input class="inp" id="eq-q" type="search" placeholder="🔎 Buscar equipamento…" aria-label="Buscar equipamento">
      ${isManager() ? `<button class="btn primary" onclick="openEquipmentForm()">➕ Novo equipamento</button>` : ""}
    </div><div id="eq-list"></div>`;
  const draw = () => {
    const q = ($("#eq-q").value || "").toLowerCase();
    const list = S.equipment.filter((e) => !q || [eqp.code(e), eqp.name(e), eqp.type(e), eqp.location(e)].join(" ").toLowerCase().includes(q));
    $("#eq-list").innerHTML = list.length ? `<div class="list">${list.map((e) => `<article class="item">
      <div class="row"><span style="font-size:1.35rem" aria-hidden="true">🚜</span>
        <div class="grow"><h3>${esc(eqp.name(e))}</h3><p class="muted small">${esc([eqp.code(e), cap(eqp.type(e))].filter(Boolean).join(" · "))}</p></div>
        ${pill(statusInfo(eqp.status(e)))}</div>
      ${eqp.location(e) ? `<div class="meta"><span class="pill info">📍 ${esc(eqp.location(e))}</span></div>` : ""}
      ${isManager() ? `<div class="row" style="margin-top:13px">
        <button class="btn sm" onclick="openEquipmentForm('${esc(eqp.id(e))}')">✏️ Editar</button>
        <button class="btn sm danger" onclick="deleteRecord('equipment','${esc(eqp.id(e))}','${esc(eqp.name(e)).replace(/'/g, "")}')">🗑️ Excluir</button></div>` : ""}
    </article>`).join("")}</div>`
    : `<div class="empty"><div class="big">🚜</div><b>Nenhum equipamento ${q ? "encontrado" : "cadastrado"}.</b>
       ${isManager() && !q ? `<p class="small" style="margin:6px 0 14px">Cadastre empilhadeiras, esteiras, shuttles e outros.</p><button class="btn primary" onclick="openEquipmentForm()">➕ Novo equipamento</button>` : ""}</div>`;
  };
  $("#eq-q").addEventListener("input", draw); draw();
}
function openEquipmentForm(id) {
  const e0 = id ? S.equipment.find((x) => String(eqp.id(x)) === String(id)) : null;
  const val = (fn) => e0 ? esc(fn(e0)) : "";
  openModal(`${sheetHead(e0 ? "Editar equipamento" : "Novo equipamento")}
  <form id="f-equipment">
    <div class="grid2">
      <label class="f"><span>Código</span><input class="inp" name="code" value="${val(eqp.code)}" placeholder="Ex.: EMP-01"></label>
      <label class="f"><span>Nome</span><input class="inp" name="name" required value="${val(eqp.name)}" placeholder="Ex.: Empilhadeira 01"></label>
      <label class="f"><span>Tipo</span><select class="inp" name="type">
        ${["empilhadeira", "esteira", "shuttle", "transpalete", "coletor", "outro"].map((t) => `<option value="${t}" ${e0 && String(eqp.type(e0)).toLowerCase() === t ? "selected" : ""}>${cap(t)}</option>`).join("")}
      </select></label>
      <label class="f"><span>Status</span><select class="inp" name="status">
        ${["ativo", "manutencao", "inativo"].map((s) => `<option value="${s}" ${e0 && String(eqp.status(e0)).toLowerCase() === s ? "selected" : ""}>${cap(s)}</option>`).join("")}
      </select></label>
      <label class="f"><span>Localização</span><input class="inp" name="location" value="${val(eqp.location)}" placeholder="Ex.: Corredor central"></label>
    </div>
    <div id="eq-err"></div>
    <button class="btn primary" style="width:100%">${e0 ? "Salvar alterações" : "Cadastrar equipamento"}</button>
  </form>`, e0 ? "Editar equipamento" : "Novo equipamento");
  $("#f-equipment").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const body = { code: fd.get("code").trim(), name: fd.get("name").trim(), type: fd.get("type"), status: fd.get("status"), location: fd.get("location").trim() };
    try {
      if (e0) { try { await api("/api/equipment/" + encodeURIComponent(id), { method: "PATCH", body }); } catch (err) { if (err.status === 404 || err.status === 405) await api("/api/equipment/" + encodeURIComponent(id), { method: "PUT", body }); else throw err; } }
      else await api("/api/equipment", { method: "POST", body });
      closeModal(); toast(e0 ? "Equipamento atualizado." : "Equipamento cadastrado.");
      await loadBootstrap(true); render();
    } catch (err) { $("#eq-err").innerHTML = `<div class="alert err">${esc(err.message)}</div>`; }
  });
}
function deleteRecord(kind, id, name) {
  openModal(`${sheetHead("Excluir registro", "Esta ação não pode ser desfeita.")}
    <p>Excluir <b>${esc(name)}</b> definitivamente?</p>
    <div class="row" style="margin-top:18px">
      <button class="btn grow" onclick="closeModal()">Cancelar</button>
      <button class="btn danger grow" id="del-yes">🗑️ Excluir</button>
    </div>`, "Confirmar exclusão");
  $("#del-yes").addEventListener("click", async () => {
    try {
      await api("/api/" + kind + "/" + encodeURIComponent(id), { method: "DELETE" });
      closeModal(); toast("Registro excluído."); await loadBootstrap(true); render();
    } catch (e) { toast(e.message); }
  });
}
function gestaoMovimentacoes(el) {
  el.innerHTML = `<section class="card" style="margin-bottom:14px"><h2 style="margin-bottom:14px">Registrar movimentação</h2>
  <form id="f-movement">
    <div class="grid2">
      <label class="f"><span>Material</span><select class="inp" name="materialId" required>
        <option value="">Selecione…</option>
        ${S.materials.map((m) => `<option value="${esc(mat.id(m))}">${esc(mat.code(m) || mat.name(m))} — ${esc(mat.name(m))}</option>`).join("")}
      </select></label>
      <label class="f"><span>Tipo</span><select class="inp" name="type">
        <option value="entrada">Entrada</option><option value="saida">Saída</option>
        <option value="transferencia">Transferência</option><option value="ajuste">Ajuste</option></select></label>
      <label class="f"><span>Quantidade</span><input class="inp" name="quantity" type="number" min="0" step="any" required value="1"></label>
      <label class="f"><span>Observação</span><input class="inp" name="note" placeholder="Opcional"></label>
      <label class="f"><span>De (endereço)</span><input class="inp" name="from" placeholder="Ex.: Recebimento"></label>
      <label class="f"><span>Para (endereço)</span><input class="inp" name="to" placeholder="Ex.: B-04-2"></label>
    </div>
    <div id="mov-err"></div>
    <button class="btn primary" ${S.materials.length ? "" : "disabled"}>Registrar movimentação</button>
    ${S.materials.length ? "" : `<p class="muted small" style="margin-top:8px">Cadastre um material antes de movimentar.</p>`}
  </form></section>
  <section class="card"><h2>Movimentações recentes</h2>
  ${S.movements.length ? `<div class="table-wrap" style="margin-top:10px"><table><thead><tr><th>Quando</th><th>Tipo</th><th>Material</th><th>Qtd.</th><th>De → Para</th></tr></thead><tbody>
    ${S.movements.slice(0, 30).map((mv) => `<tr><td>${esc(fmtDate(pick(mv, ["createdAt", "created_at"])))}</td>
      <td>${pill({ label: cap(pick(mv, ["type", "tipo"], "Movimentação")), cls: "info" })}</td>
      <td>${esc(pick(mv, ["materialName", "materialCode", "materialId", "material"], "—"))}</td>
      <td>${fmtN(pick(mv, ["quantity", "quantidade", "qty"], 0))}</td>
      <td>${esc([pick(mv, ["from", "de", "fromAddress", "origem"]), pick(mv, ["to", "para", "toAddress", "destino"])].filter(Boolean).join(" → ") || "—")}</td></tr>`).join("")}
    </tbody></table></div>`
  : `<div class="empty" style="margin-top:12px"><div class="big">🔁</div>Nenhuma movimentação registrada ainda.</div>`}</section>`;
  $("#f-movement").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api("/api/movements", { method: "POST", body: { materialId: fd.get("materialId"), type: fd.get("type"), quantity: num(fd.get("quantity")), from: fd.get("from").trim(), to: fd.get("to").trim(), note: fd.get("note").trim() } });
      toast("Movimentação registrada."); await loadBootstrap(true); render();
    } catch (err) { $("#mov-err").innerHTML = `<div class="alert err">${esc(err.message)}</div>`; }
  });
}
function gestaoImportar(el) {
  el.innerHTML = `<section class="card"><h2>Importar materiais por CSV</h2>
  <p class="muted small" style="margin:8px 0 14px">Cole o conteúdo ou envie um arquivo <b>.csv</b>. Primeira linha com os títulos das colunas. Colunas aceitas: <code>codigo, nome, lote, quantidade, peso, endereco, status, validade</code> (separador vírgula ou ponto e vírgula).</p>
  <div class="alert warn">Exemplo:<br><code>codigo;nome;lote;quantidade;peso;endereco;status;validade<br>SKU-1001;Caixa de parafusos;L2026-08;120;45,5;B-04-2;ativo;2027-12-31</code></div>
  <form id="f-import">
    <label class="f"><span>Arquivo CSV</span><input class="inp" type="file" id="csv-file" accept=".csv,text/csv,text/plain"></label>
    <label class="f"><span>Ou cole o CSV aqui</span><textarea class="inp" id="csv-text" style="min-height:150px" placeholder="codigo;nome;lote;quantidade;peso;endereco;status;validade"></textarea></label>
    <p class="muted small" id="csv-count" aria-live="polite"></p>
    <div id="import-err" style="margin-top:10px"></div>
    <button class="btn primary" style="margin-top:6px">📥 Importar materiais</button>
  </form></section>`;
  const text = $("#csv-text"), count = $("#csv-count");
  const update = () => { const lines = text.value.split("\n").filter((l) => l.trim()).length; count.textContent = lines ? Math.max(0, lines - 1) + " linha(s) de material detectada(s)." : ""; };
  text.addEventListener("input", update);
  $("#csv-file").addEventListener("change", async (e) => {
    const file = e.target.files[0]; if (!file) return;
    text.value = await file.text(); update(); toast("Arquivo carregado: " + file.name);
  });
  $("#f-import").addEventListener("submit", async (e) => {
    e.preventDefault();
    const csv = text.value.trim();
    if (!csv) { $("#import-err").innerHTML = `<div class="alert warn">Cole o CSV ou selecione um arquivo primeiro.</div>`; return; }
    try {
      const d = await api("/api/materials/import", { method: "POST", body: { csv } });
      const n = pick(d, ["imported", "count", "created", "total"], "");
      toast("Importação concluída" + (n !== "" ? ": " + n + " material(is)." : "."));
      await loadBootstrap(true); S.gestaoSec = "materiais"; render();
    } catch (err) { $("#import-err").innerHTML = `<div class="alert err">${esc(err.message)}</div>`; }
  });
}
async function gestaoEquipe(el) {
  el.innerHTML = `<div class="card" style="text-align:center;padding:36px"><div class="spinner"></div><p class="muted" style="margin-top:14px">Carregando equipe…</p></div>`;
  try {
    const [u, i] = await Promise.all([api("/api/users"), api("/api/invites")]);
    S.users = arr(u.users || u); S.invites = arr(i.invites || i);
  } catch (e) { el.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; return; }
  if (S.tab !== "gestao" || S.gestaoSec !== "equipe" || !el.isConnected) return;
  el.innerHTML = `
  <section class="card" style="margin-bottom:14px"><h2>Convidar para a equipe</h2>
    <p class="muted small" style="margin:8px 0 14px">Gere um código e envie para a pessoa. Ela entra pela opção “Tenho convite” na tela inicial.</p>
    <form id="f-invite-new"><div class="grid2">
      <label class="f"><span>Perfil do convidado</span><select class="inp" name="role">
        <option value="operador">Operador</option><option value="responsavel">Responsável</option><option value="gestor">Gestor</option>
      </select></label>
      <label class="f"><span>E-mail (opcional)</span><input class="inp" name="email" type="email" placeholder="pessoa@empresa.com.br"></label>
    </div>
    <div id="invite-result"></div>
    <button class="btn primary">✉️ Gerar código de convite</button></form>
    ${S.invites.length ? `<h3 style="margin:20px 0 10px">Convites gerados</h3><div class="list">${S.invites.map((inv) => `
      <div class="item" style="padding:13px"><div class="row">
        <div class="grow"><b style="letter-spacing:.04em">${esc(pick(inv, ["code", "codigo"], "—"))}</b>
        <p class="muted small">${esc(roleLabel(pick(inv, ["role", "perfil"])))}${pick(inv, ["email"]) ? " · " + esc(pick(inv, ["email"])) : ""} · ${esc(fmtDate(pick(inv, ["createdAt", "created_at"])))}</p></div>
        ${pill(statusInfo(pick(inv, ["status"], pick(inv, ["usedAt", "used"]) ? "usado" : "pendente")))}
        <button class="btn sm" data-copy="${esc(pick(inv, ["code", "codigo"]))}">📋 Copiar</button>
      </div></div>`).join("")}</div>` : ""}
  </section>
  <section class="card"><h2 style="margin-bottom:12px">Usuários da empresa (${S.users.length})</h2>
    ${S.users.length ? `<div class="list">${S.users.map((u) => {
      const active = u.active !== false && !/inativ|desativ/.test(String(pick(u, ["status"], "")).toLowerCase());
      const isMe = String(pick(u, ["id", "_id"])) === String(pick(S.user, ["id", "_id"]));
      return `<div class="item" style="padding:14px"><div class="row">
        <span style="font-size:1.3rem" aria-hidden="true">👤</span>
        <div class="grow"><b>${esc(pick(u, ["name", "nome"], "Usuário"))}${isMe ? " (você)" : ""}</b>
        <p class="muted small">${esc(pick(u, ["email"]))}</p></div>
        ${pill({ label: active ? "Ativo" : "Inativo", cls: active ? "ok" : "bad" })}
      </div>
      <div class="row" style="margin-top:12px">
        <label class="small muted">Perfil
          <select class="inp" style="width:auto;min-height:40px;padding:8px 10px;margin-left:6px" data-user-role="${esc(pick(u, ["id", "_id"]))}" ${isMe ? "disabled" : ""} aria-label="Perfil de ${esc(pick(u, ["name", "nome"], "usuário"))}">
            ${[["operador", "Operador"], ["responsavel", "Responsável"], ["gestor", "Gestor"]].map(([val, l]) => `<option value="${val}" ${String(pick(u, ["role", "perfil"])).toLowerCase() === val || (val === "gestor" && /gest|admin|owner/.test(String(pick(u, ["role", "perfil"])).toLowerCase())) ? "selected" : ""}>${l}</option>`).join("")}
          </select></label>
        ${isMe ? "" : `<button class="btn sm ${active ? "danger" : ""}" data-user-active="${esc(pick(u, ["id", "_id"]))}" data-active="${active ? "0" : "1"}">${active ? "Desativar" : "Reativar"}</button>`}
      </div></div>`;
    }).join("")}</div>` : `<div class="empty"><div class="big">👥</div>Nenhum usuário listado.</div>`}
  </section>`;
  $$("[data-copy]", el).forEach((b) => b.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(b.dataset.copy); toast("Código copiado."); } catch { toast("Copie o código manualmente: " + b.dataset.copy); }
  }));
  $("#f-invite-new").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const d = await api("/api/invites", { method: "POST", body: { role: fd.get("role"), email: fd.get("email").trim() || undefined } });
      const code = pick(d.invite || d, ["code", "codigo"]);
      $("#invite-result").innerHTML = code ? `<div class="alert ok">Código gerado: <b style="font-size:1.1rem;letter-spacing:.05em">${esc(code)}</b>
        <button type="button" class="btn sm" style="margin-left:10px" id="copy-new-invite">📋 Copiar</button></div>` : `<div class="alert ok">Convite gerado.</div>`;
      const copyBtn = $("#copy-new-invite");
      if (copyBtn) copyBtn.addEventListener("click", async () => { try { await navigator.clipboard.writeText(code); toast("Código copiado."); } catch { toast("Copie manualmente: " + code); } });
      const i = await api("/api/invites").catch(() => null);
      if (i) S.invites = arr(i.invites || i);
    } catch (err) { $("#invite-result").innerHTML = `<div class="alert err">${esc(err.message)}</div>`; }
  });
  $$("[data-user-role]", el).forEach((sel) => sel.addEventListener("change", async () => {
    try { await api("/api/users/" + encodeURIComponent(sel.dataset.userRole), { method: "PATCH", body: { role: sel.value } }); toast("Perfil atualizado."); }
    catch (e) { toast(e.message); renderView(false); }
  }));
  $$("[data-user-active]", el).forEach((b) => b.addEventListener("click", async () => {
    try {
      await api("/api/users/" + encodeURIComponent(b.dataset.userActive), { method: "PATCH", body: { active: b.dataset.active === "1" } });
      toast(b.dataset.active === "1" ? "Usuário reativado." : "Usuário desativado."); renderView(false);
    } catch (e) { toast(e.message); }
  }));
}
function gestaoDemo(el) {
  el.innerHTML = `<section class="card">
    <div class="row"><span style="font-size:1.6rem" aria-hidden="true">🧪</span>
    <div class="grow"><h2>Dados de demonstração</h2>
    <p class="muted small">Carrega materiais, equipamentos, checklists e anomalias de exemplo para conhecer o sistema.</p></div>
    <span class="pill warn">DEMONSTRAÇÃO</span></div>
    <div class="alert warn" style="margin-top:16px">⚠️ Use apenas para conhecer o sistema. Não misture com dados reais da operação sem conferir o que foi carregado.</div>
    <button class="btn primary" id="btn-seed">🧪 Carregar demonstração</button>
    <p class="muted small" style="margin-top:12px">Depois de carregar, veja as caixas no Sinótico e os números nos Indicadores.</p>
  </section>`;
  $("#btn-seed").addEventListener("click", () => {
    openModal(`${sheetHead("Carregar demonstração?", "Serão criados dados de exemplo na sua empresa.")}
      <div class="row"><button class="btn grow" onclick="closeModal()">Cancelar</button>
      <button class="btn primary grow" id="seed-yes">🧪 Carregar</button></div>`, "Confirmar demonstração");
    $("#seed-yes").addEventListener("click", async (e) => {
      e.target.disabled = true; e.target.textContent = "Carregando…";
      try {
        await api("/api/seed", { method: "POST", body: {} });
        closeModal(); toast("Demonstração carregada. Veja o Sinótico! 🧭");
        S.tab = "sinotico"; await loadBootstrap(true); render();
      } catch (err) { closeModal(); toast(err.message); }
    });
  });
}

/* ================= INÍCIO ================= */
(async function init() {
  api("/api/health", { allow401: true }).catch(() => null);
  try {
    const me = await api("/api/auth/me", { allow401: true });
    if (me && (me.user || me.id)) {
      S.user = me.user || me; S.company = me.company || null;
      await enterApp();
      return;
    }
  } catch { /* sem sessão: tela de acesso */ }
  S.loading = false;
  render();
})();
window.addEventListener("resize", () => Stage.resize());
