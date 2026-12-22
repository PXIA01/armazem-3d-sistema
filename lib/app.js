'use strict';
/**
 * Armazém 3D Sistema — API core (transport-agnostic).
 *
 * createApp({ store, now, ... }) -> { handle(request), store }
 * request:  { method, path, query?, headers?, body? (object|string), ip? }
 * response: { status, headers, body (object) }
 *
 * server.js (local) and netlify/functions/api.js (production) are thin
 * adapters over this core, so behavior is identical in both.
 */
const { hashPassword, verifyPassword, sha256, randomToken, randomCode, hashCode, id } = require('./security');
const { createStoreFromEnv, sanitizeError } = require('./store');

const ROLES = ['gestor', 'operador', 'responsavel'];
const EQUIPMENT_TYPES = ['empilhadeira', 'esteira', 'shuttle', 'ferramenta'];
const MOVEMENT_TYPES = ['entrada', 'saida', 'transferencia', 'ajuste'];
const PRIORITIES = ['baixa', 'media', 'alta', 'critica'];
const SESSION_COOKIE = 'armazem_session';
const SESSION_DAYS = 7;
const INVITE_DAYS = 7;

class HttpError extends Error {
  constructor(status, message, code, opts = {}) {
    super(message);
    this.status = status;
    this.code = code || 'error';
    this.persist = Boolean(opts.persist);
  }
}
const bad = (msg) => new HttpError(400, msg, 'validation');
const unauthorized = (msg = 'Não autenticado') => new HttpError(401, msg, 'unauthorized');
const forbidden = (msg = 'Sem permissão para esta ação') => new HttpError(403, msg, 'forbidden');
const notFound = (msg = 'Não encontrado') => new HttpError(404, msg, 'not_found');
const conflict = (msg) => new HttpError(409, msg, 'conflict');

// ---------- small helpers ----------
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
function reqStr(body, field, label) {
  const v = body ? body[field] : undefined;
  if (typeof v !== 'string' || !v.trim()) throw bad(`Campo obrigatório: ${label || field}`);
  return v.trim();
}
function optStr(body, field, fallback = '') {
  const v = body ? body[field] : undefined;
  if (v === undefined || v === null) return fallback;
  if (typeof v !== 'string') throw bad(`Campo inválido: ${field}`);
  return v.trim();
}
function num(value, field, { min = null, fallback = null } = {}) {
  if (value === undefined || value === null || value === '') {
    if (fallback !== null) return fallback;
    throw bad(`Campo obrigatório: ${field}`);
  }
  const n = typeof value === 'string' ? Number(value.replace(',', '.')) : Number(value);
  if (!Number.isFinite(n)) throw bad(`Campo numérico inválido: ${field}`);
  if (min !== null && n < min) throw bad(`Campo ${field} deve ser >= ${min}`);
  return n;
}
function optDate(value, field) {
  if (value === undefined || value === null || value === '') return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw bad(`Data inválida: ${field}`);
  return d.toISOString();
}
function validEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}
function normEmail(body) {
  const email = reqStr(body, 'email', 'e-mail').toLowerCase();
  if (!validEmail(email)) throw bad('E-mail inválido');
  return email;
}
function validPassword(body, field = 'password') {
  const pw = body ? body[field] : undefined;
  if (typeof pw !== 'string' || pw.length < 8) throw bad('A senha deve ter pelo menos 8 caracteres');
  return pw;
}
const round3 = (n) => Math.round(n * 1000) / 1000;

function normalizeAddress(value) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value === 'string') return value.trim();
  if (isObj(value)) {
    const out = {};
    for (const k of ['aisle', 'module', 'level', 'bay']) {
      if (value[k] !== undefined && value[k] !== null && value[k] !== '') out[k] = String(value[k]).trim();
    }
    return out;
  }
  throw bad('Endereço inválido');
}
function addressText(address) {
  if (!address) return '';
  if (typeof address === 'string') return address;
  return [address.aisle, address.module, address.level, address.bay].filter(Boolean).join('-');
}
function normalizePosition(value) {
  if (value === undefined || value === null) return { x: 0, y: 0, z: 0 };
  if (!isObj(value)) throw bad('Posição inválida');
  return {
    x: num(value.x, 'position.x', { fallback: 0 }),
    y: num(value.y, 'position.y', { fallback: 0 }),
    z: num(value.z, 'position.z', { fallback: 0 }),
  };
}

// ---------- serializers (never leak hashes/secrets) ----------
const publicCompany = (c) => ({
  id: c.id, name: c.name, capacityAddresses: c.capacityAddresses,
  demoSeededAt: c.demoSeededAt || null, createdAt: c.createdAt, updatedAt: c.updatedAt,
});
const publicUser = (u) => ({
  id: u.id, companyId: u.companyId, name: u.name, email: u.email, role: u.role,
  active: u.active, createdAt: u.createdAt, updatedAt: u.updatedAt,
});
const publicMaterial = (m) => ({
  id: m.id, companyId: m.companyId, code: m.code, name: m.name, lot: m.lot,
  quantity: m.quantity, unit: m.unit, unitWeightKg: m.unitWeightKg,
  totalWeightKg: round3(m.quantity * m.unitWeightKg),
  address: m.address, addressText: addressText(m.address), position: m.position,
  status: m.status, expiresAt: m.expiresAt, demo: Boolean(m.demo),
  createdAt: m.createdAt, updatedAt: m.updatedAt,
});
const publicEquipment = (e) => ({
  id: e.id, companyId: e.companyId, type: e.type, code: e.code, name: e.name,
  status: e.status, area: e.area, demo: Boolean(e.demo),
  createdAt: e.createdAt, updatedAt: e.updatedAt,
});
const publicChecklist = (c) => ({ ...c });
const publicAnomaly = (a) => ({ ...a });
const publicMovement = (m) => ({ ...m });
const publicNotification = (n) => ({ ...n });
function publicInvite(inv, nowMs) {
  const status = inv.usedAt ? 'usado' : (new Date(inv.expiresAt).getTime() < nowMs ? 'expirado' : 'ativo');
  return {
    id: inv.id, companyId: inv.companyId, role: inv.role, email: inv.email || null,
    status, expiresAt: inv.expiresAt, usedAt: inv.usedAt || null, usedBy: inv.usedBy || null,
    createdBy: inv.createdBy, createdAt: inv.createdAt,
  };
}

// Minimal CSV parser with quoted-field support.
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', inQuotes = false;
  const s = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"' && s[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

function dayKey(date, timeZone) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

function createApp(options = {}) {
  const store = options.store || createStoreFromEnv(options.env || process.env);
  const env = options.env || process.env;
  const nowFn = options.now || (() => new Date());
  const timeZone = options.timeZone || env.TZ_NAME || 'America/Boa_Vista';
  const defaultCapacity = Number(options.defaultCapacity || env.DEFAULT_CAPACITY_ADDRESSES || 1000);
  const rateCfg = { max: 10, windowMs: 15 * 60 * 1000, ...(options.rateLimit || {}) };
  const allowedOrigins = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const secureCookie = options.secureCookie !== undefined
    ? options.secureCookie
    : (env.COOKIE_SECURE === '1' || env.NODE_ENV === 'production');

  const now = () => nowFn();
  const nowIso = () => now().toISOString();
  const nowMs = () => now().getTime();

  function json(status, body, headers = {}) {
    return { status, headers: { 'content-type': 'application/json; charset=utf-8', ...headers }, body };
  }
  function sessionCookie(token, req) {
    const secure = secureCookie || (req.headers && req.headers['x-forwarded-proto'] === 'https');
    return `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure ? '; Secure' : ''}`;
  }
  function clearCookie() {
    return `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
  }
  function cookieToken(req) {
    const header = (req.headers && req.headers.cookie) || '';
    for (const part of header.split(';')) {
      const [k, ...rest] = part.trim().split('=');
      if (k === SESSION_COOKIE) return rest.join('=');
    }
    return null;
  }

  // CSRF: mutations must be JSON; when a session cookie rides along, a
  // cross-origin Origin is rejected (SameSite=Lax is the first line).
  function checkCsrf(req) {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
    const ct = (req.headers && req.headers['content-type']) || '';
    const hasBody = req.body !== undefined && req.body !== null && req.body !== '';
    if (hasBody && !ct.includes('application/json')) {
      throw new HttpError(415, 'Content-Type deve ser application/json', 'unsupported_media_type');
    }
    if (cookieToken(req)) {
      const origin = req.headers && req.headers.origin;
      if (origin) {
        let originHost = null;
        try { originHost = new URL(origin).host; } catch { /* invalid origin below */ }
        const host = req.headers.host;
        if (!allowedOrigins.includes(origin) && (!originHost || (host && originHost !== host))) {
          throw new HttpError(403, 'Origem não permitida (CSRF)', 'csrf');
        }
      }
    }
  }

  function rateLimit(state, key) {
    const t = nowMs();
    state.rateLimits = state.rateLimits.filter((r) => t - r.windowStart < rateCfg.windowMs);
    let entry = state.rateLimits.find((r) => r.key === key);
    if (!entry) { entry = { key, count: 0, windowStart: t }; state.rateLimits.push(entry); }
    if (entry.count >= rateCfg.max) {
      throw new HttpError(429, 'Muitas tentativas. Aguarde alguns minutos e tente de novo.', 'rate_limited', { persist: true });
    }
    entry.count += 1;
  }
  function rateLimitClear(state, key) {
    state.rateLimits = state.rateLimits.filter((r) => r.key !== key);
  }

  function createSession(state, user) {
    const token = randomToken();
    const t = nowMs();
    state.sessions = state.sessions.filter((s) => new Date(s.expiresAt).getTime() > t);
    state.sessions.push({
      id: id('ses'), userId: user.id, companyId: user.companyId,
      tokenHash: sha256(token), createdAt: nowIso(),
      expiresAt: new Date(t + SESSION_DAYS * 86400 * 1000).toISOString(),
    });
    return token;
  }
  function authContext(state, req) {
    const token = cookieToken(req);
    if (!token) return null;
    const session = state.sessions.find((s) => s.tokenHash === sha256(token));
    if (!session || new Date(session.expiresAt).getTime() <= nowMs()) return null;
    const user = state.users.find((u) => u.id === session.userId);
    if (!user || !user.active) return null;
    const company = state.companies.find((c) => c.id === user.companyId);
    if (!company) return null;
    return { user, company, session };
  }
  function requireAuth(state, req) {
    const ctx = authContext(state, req);
    if (!ctx) throw unauthorized();
    return ctx;
  }
  function requireRole(ctx, roles) {
    if (!roles.includes(ctx.user.role)) throw forbidden();
  }

  function makeRecoveryCodes(user) {
    const codes = Array.from({ length: 8 }, () => randomCode(3, 4));
    user.recoveryCodes = codes.map((code) => ({ hash: hashCode(code), usedAt: null, createdAt: nowIso() }));
    return codes;
  }

  function notify(state, companyId, userIds, type, title, message, entityType, entityId) {
    const seen = new Set();
    for (const userId of userIds) {
      if (!userId || seen.has(userId)) continue;
      seen.add(userId);
      state.notifications.push({
        id: id('ntf'), companyId, userId, type, title, message,
        entityType, entityId, readAt: null, createdAt: nowIso(),
      });
    }
  }

  const companyRows = (state, key, companyId) => state[key].filter((r) => r.companyId === companyId);
  const byCreatedDesc = (a, b) => String(b.createdAt).localeCompare(String(a.createdAt));

  function buildMaterial(state, companyId, input, existing) {
    const m = existing || { id: id('mat'), companyId, createdAt: nowIso(), demo: Boolean(input.demo) };
    if (!existing || input.code !== undefined) m.code = reqStr(input, 'code', 'código');
    if (!existing || input.name !== undefined) m.name = reqStr(input, 'name', 'nome');
    if (!existing || input.lot !== undefined) m.lot = optStr(input, 'lot');
    if (!existing || input.quantity !== undefined) m.quantity = num(input.quantity, 'quantity', { min: 0, fallback: existing ? undefined : 0 });
    if (!existing || input.unit !== undefined) m.unit = optStr(input, 'unit', 'un') || 'un';
    const totalWeightInput = input.totalWeightKg !== undefined ? input.totalWeightKg
      : input.weight !== undefined ? input.weight
      : input.peso !== undefined ? input.peso : undefined;
    if (input.unitWeightKg !== undefined) {
      m.unitWeightKg = num(input.unitWeightKg, 'unitWeightKg', { min: 0 });
    } else if (totalWeightInput !== undefined) {
      const total = num(totalWeightInput, 'totalWeightKg', { min: 0 });
      const qty = m.quantity !== undefined ? m.quantity : 0;
      m.unitWeightKg = qty > 0 ? round3(total / qty) : total;
    } else if (!existing) {
      m.unitWeightKg = 0;
    }
    if (!existing || input.address !== undefined) m.address = normalizeAddress(input.address);
    if (!existing || input.position !== undefined) m.position = normalizePosition(input.position);
    if (!existing || input.status !== undefined) m.status = optStr(input, 'status', 'disponivel') || 'disponivel';
    if (!existing || input.expiresAt !== undefined) m.expiresAt = optDate(input.expiresAt, 'expiresAt');
    const dup = state.materials.find((x) => x.companyId === companyId && x.id !== m.id
      && x.code.toLowerCase() === m.code.toLowerCase());
    if (dup) throw conflict(`Já existe material com o código ${m.code} nesta empresa`);
    m.updatedAt = nowIso();
    return m;
  }

  function buildEquipment(state, companyId, input, existing) {
    const e = existing || { id: id('eqp'), companyId, createdAt: nowIso(), demo: Boolean(input.demo) };
    if (!existing || input.type !== undefined) {
      const type = reqStr(input, 'type', 'tipo');
      if (!EQUIPMENT_TYPES.includes(type)) throw bad(`Tipo de equipamento inválido: ${type}`);
      e.type = type;
    }
    if (!existing || input.code !== undefined) e.code = reqStr(input, 'code', 'código');
    if (!existing || input.name !== undefined) e.name = reqStr(input, 'name', 'nome');
    if (!existing || input.status !== undefined) e.status = optStr(input, 'status', 'operacional') || 'operacional';
    if (!existing || input.area !== undefined) e.area = optStr(input, 'area');
    const dup = state.equipment.find((x) => x.companyId === companyId && x.id !== e.id
      && x.code.toLowerCase() === e.code.toLowerCase());
    if (dup) throw conflict(`Já existe equipamento com o código ${e.code} nesta empresa`);
    e.updatedAt = nowIso();
    return e;
  }

  function computeKpis(state, company) {
    const materials = companyRows(state, 'materials', company.id);
    const equipment = companyRows(state, 'equipment', company.id);
    const checklists = companyRows(state, 'checklists', company.id);
    const anomalies = companyRows(state, 'anomalies', company.id);
    const movements = companyRows(state, 'movements', company.id);
    const occupied = new Set(
      materials.filter((m) => m.quantity > 0 && addressText(m.address))
        .map((m) => addressText(m.address).toLowerCase())
    );
    const capacity = company.capacityAddresses || defaultCapacity;
    const today = dayKey(now(), timeZone);
    const countBy = (rows, field) => rows.reduce((acc, r) => {
      const k = r[field] || 'sem_status';
      acc[k] = (acc[k] || 0) + 1;
      return acc;
    }, {});
    const avg = (values) => (values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : null);
    const acceptValues = anomalies.filter((a) => a.acceptSeconds !== null && a.acceptSeconds !== undefined).map((a) => a.acceptSeconds);
    const resolveValues = anomalies.filter((a) => a.resolveSeconds !== null && a.resolveSeconds !== undefined).map((a) => a.resolveSeconds);
    const nonConformities = checklists.reduce((sum, c) => sum + (c.nonConformities ? c.nonConformities.length : 0), 0);
    return {
      capacityAddresses: capacity,
      occupiedAddresses: occupied.size,
      occupancyPercent: capacity > 0 ? round3((occupied.size / capacity) * 100) : 0,
      materials: {
        count: materials.length,
        totalQuantity: round3(materials.reduce((s, m) => s + m.quantity, 0)),
        boxes: round3(materials.reduce((s, m) => s + m.quantity, 0)),
        totalWeightKg: round3(materials.reduce((s, m) => s + m.quantity * m.unitWeightKg, 0)),
      },
      movements: {
        today: movements.filter((m) => dayKey(new Date(m.createdAt), timeZone) === today).length,
        total: movements.length,
      },
      equipment: { total: equipment.length, byStatus: countBy(equipment, 'status'), byType: countBy(equipment, 'type') },
      checklists: {
        total: checklists.length,
        pending: checklists.filter((c) => c.status === 'pendente').length,
        completed: checklists.filter((c) => c.status === 'concluido').length,
        overdue: checklists.filter((c) => c.status === 'pendente' && c.dueAt && new Date(c.dueAt).getTime() < nowMs()).length,
        nonConformities,
      },
      anomalies: {
        total: anomalies.length,
        open: anomalies.filter((a) => a.status !== 'resolvida').length,
        byStatus: countBy(anomalies, 'status'),
        byPriority: countBy(anomalies, 'priority'),
        avgAcceptSeconds: avg(acceptValues),
        avgResolveSeconds: avg(resolveValues),
      },
      avgAcceptSeconds: avg(acceptValues),
      avgResolveSeconds: avg(resolveValues),
      generatedAt: nowIso(),
    };
  }

  function seedDemo(state, ctx) {
    const company = ctx.company;
    const already = Boolean(company.demoSeededAt)
      || state.materials.some((m) => m.companyId === company.id && m.demo);
    if (already) {
      return {
        seeded: false, alreadySeeded: true,
        counts: {
          materials: state.materials.filter((m) => m.companyId === company.id && m.demo).length,
          equipment: state.equipment.filter((e) => e.companyId === company.id && e.demo).length,
          checklists: state.checklists.filter((c) => c.companyId === company.id && c.demo).length,
          anomalies: state.anomalies.filter((a) => a.companyId === company.id && a.demo).length,
        },
      };
    }
    const demoMaterials = [
      ['MAT-001', 'Caixa de papelão 40x40', 'L2026-01', 120, 0.8, 'A', '01', '1', '01'],
      ['MAT-002', 'Filme stretch 500mm', 'L2026-02', 48, 2.5, 'A', '01', '2', '01'],
      ['MAT-003', 'Parafuso sextavado M8 (cx)', 'L2026-03', 300, 1.2, 'A', '02', '1', '02'],
      ['MAT-004', 'Motor elétrico 1CV', 'L2026-04', 12, 14.5, 'B', '01', '1', '01'],
      ['MAT-005', 'Rolamento 6204', 'L2026-05', 500, 0.11, 'B', '02', '3', '04'],
      ['MAT-006', 'Palete PBR madeira', 'L2026-06', 80, 25, 'C', '01', '1', '01'],
      ['MAT-007', 'Etiqueta térmica 100x150', 'L2026-07', 200, 0.4, 'C', '02', '2', '03'],
      ['MAT-008', 'Óleo lubrificante 20L', 'L2026-08', 24, 18, 'D', '01', '1', '02'],
      ['MAT-009', 'Correia transportadora 10m', 'L2026-09', 6, 32, 'D', '02', '2', '01'],
      ['MAT-010', 'Sensor fotoelétrico', 'L2026-10', 60, 0.2, 'A', '03', '4', '05'],
      ['MAT-011', 'Bateria tracionária 48V', 'L2026-11', 4, 380, 'B', '03', '1', '01'],
      ['MAT-012', 'Luva de proteção (par)', 'L2026-12', 1000, 0.05, 'C', '03', '3', '02'],
    ];
    let createdMaterials = 0;
    demoMaterials.forEach(([code, name, lot, quantity, unitWeightKg, aisle, module_, level, bay], i) => {
      if (state.materials.some((m) => m.companyId === company.id && m.code.toLowerCase() === code.toLowerCase())) return;
      createdMaterials++;
      const material = buildMaterial(state, company.id, {
        code, name, lot, quantity, unit: 'un', unitWeightKg, demo: true,
        address: { aisle, module: module_, level, bay },
        position: { x: (aisle.charCodeAt(0) - 65) * 6, y: Number(level) * 1.6, z: Number(module_) * 3 + Number(bay) },
        status: 'disponivel',
      });
      state.materials.push(material);
      state.movements.push({
        id: id('mov'), companyId: company.id, materialId: material.id,
        materialCode: code, materialName: name, type: 'entrada', quantity,
        from: 'demonstração', to: addressText(material.address),
        note: 'Entrada de demonstração (seed)', balanceAfter: quantity,
        by: ctx.user.id, demo: true, createdAt: new Date(nowMs() - i * 60000).toISOString(),
      });
    });
    const demoEquipment = [
      ['empilhadeira', 'EMP-01', 'Empilhadeira elétrica 01', 'operacional', 'Expedição'],
      ['empilhadeira', 'EMP-02', 'Empilhadeira elétrica 02', 'manutencao', 'Recebimento'],
      ['esteira', 'EST-01', 'Esteira 01', 'operacional', 'Separação'],
      ['esteira', 'EST-03', 'Esteira 03', 'operacional', 'Separação'],
      ['shuttle', 'SHU-01', 'Shuttle de paletes 01', 'operacional', 'Racks A-B'],
      ['ferramenta', 'FER-01', 'Transpalete manual', 'operacional', 'Expedição'],
    ].map(([type, code, name, status, area]) => {
      const existing = state.equipment.find((e) => e.companyId === company.id && e.code.toLowerCase() === code.toLowerCase());
      if (existing) return existing;
      const e = buildEquipment(state, company.id, { type, code, name, status, area, demo: true });
      state.equipment.push(e);
      return e;
    });
    const mkChecklist = (equipment, title, items) => ({
      id: id('chk'), companyId: company.id, equipmentId: equipment.id,
      equipmentCode: equipment.code, equipmentName: equipment.name, title,
      items: items.map((label) => ({ id: id('item'), label })),
      assignedTo: ctx.user.id, dueAt: new Date(nowMs() + 86400 * 1000).toISOString(),
      status: 'pendente', answers: [], nonConformities: [], notes: '',
      submittedBy: null, submittedAt: null, demo: true,
      createdBy: ctx.user.id, createdAt: nowIso(), updatedAt: nowIso(),
    });
    state.checklists.push(mkChecklist(demoEquipment[0], 'Checklist diário da empilhadeira', [
      'Nível de bateria acima de 30%', 'Garfo sem trincas ou empeno', 'Freio e buzina funcionando',
      'Vazamentos hidráulicos', 'Pneus em bom estado',
    ]));
    state.checklists.push(mkChecklist(demoEquipment[3], 'Inspeção da Esteira 03', [
      'Correia alinhada', 'Sensores limpos', 'Botão de emergência testado', 'Ruído anormal',
    ]));
    const anomaly = {
      id: id('ano'), companyId: company.id, title: 'Esteira 03 parando intermitente (demonstração)',
      type: 'falha_equipamento', area: 'Separação', equipmentId: demoEquipment[3].id,
      materialId: null, lot: '', description: 'Anomalia de demonstração criada pelo seed.',
      priority: 'alta', status: 'aberta', responsibleId: null, demo: true,
      createdBy: ctx.user.id, createdAt: nowIso(), updatedAt: nowIso(),
      acceptedBy: null, acceptedAt: null, acceptSeconds: null,
      startedBy: null, startedAt: null, resolvedBy: null, resolvedAt: null,
      resolveSeconds: null, resolutionSeconds: null, cause: '', action: '',
      events: [{ type: 'created', by: ctx.user.id, at: nowIso(), note: 'Seed de demonstração' }],
    };
    state.anomalies.push(anomaly);
    company.demoSeededAt = nowIso();
    company.updatedAt = nowIso();
    return {
      seeded: true, alreadySeeded: false,
      counts: { materials: createdMaterials, equipment: demoEquipment.filter((e) => e.demo).length, checklists: 2, anomalies: 1 },
    };
  }

  async function route(state, req) {
    const { method, segments, body, query } = req;
    const seg = segments.join('/');
    const ip = req.ip || 'unknown';

    // ---- public auth ----
    if (method === 'POST' && seg === 'auth/register') {
      const companyName = reqStr(body, 'companyName', 'nome da empresa');
      const name = reqStr(body, 'name', 'nome');
      const email = normEmail(body);
      const password = validPassword(body);
      if (state.users.some((u) => u.email === email)) throw conflict('Este e-mail já está cadastrado');
      const capacity = body.capacityAddresses !== undefined
        ? Math.max(1, Math.floor(num(body.capacityAddresses, 'capacityAddresses', { min: 1 })))
        : defaultCapacity;
      const company = {
        id: id('cmp'), name: companyName, capacityAddresses: capacity,
        demoSeededAt: null, createdAt: nowIso(), updatedAt: nowIso(),
      };
      const user = {
        id: id('usr'), companyId: company.id, name, email, role: 'gestor', active: true,
        passwordHash: await hashPassword(password), recoveryCodes: [],
        createdAt: nowIso(), updatedAt: nowIso(),
      };
      const recoveryCodes = makeRecoveryCodes(user);
      state.companies.push(company);
      state.users.push(user);
      const token = createSession(state, user);
      return json(201, { user: publicUser(user), company: publicCompany(company), recoveryCodes },
        { 'set-cookie': sessionCookie(token, req) });
    }

    if (method === 'POST' && seg === 'auth/login') {
      const email = normEmail(body);
      const password = typeof body.password === 'string' ? body.password : '';
      const key = `login:${ip}:${email}`;
      rateLimit(state, key);
      const user = state.users.find((u) => u.email === email);
      const ok = user && user.active && (await verifyPassword(password, user.passwordHash));
      if (!ok) {
        throw new HttpError(401, 'E-mail ou senha inválidos', 'invalid_credentials', { persist: true });
      }
      rateLimitClear(state, key);
      const company = state.companies.find((c) => c.id === user.companyId);
      const token = createSession(state, user);
      return json(200, { user: publicUser(user), company: publicCompany(company) },
        { 'set-cookie': sessionCookie(token, req) });
    }

    if (method === 'POST' && seg === 'auth/logout') {
      const token = cookieToken(req);
      if (token) state.sessions = state.sessions.filter((s) => s.tokenHash !== sha256(token));
      return json(200, { ok: true }, { 'set-cookie': clearCookie() });
    }

    if (method === 'POST' && seg === 'auth/reset') {
      const email = String((body && body.email) || '').trim().toLowerCase();
      const code = String((body && body.code) || '');
      const key = `reset:${ip}:${email}`;
      rateLimit(state, key);
      const generic = () => new HttpError(400, 'E-mail ou código inválido', 'invalid_reset', { persist: true });
      const user = state.users.find((u) => u.email === email);
      if (!user || !code) throw generic();
      const entry = (user.recoveryCodes || []).find((c) => !c.usedAt && c.hash === hashCode(code));
      if (!entry) throw generic();
      const newPassword = validPassword(body, 'newPassword');
      entry.usedAt = nowIso();
      user.passwordHash = await hashPassword(newPassword);
      user.updatedAt = nowIso();
      state.sessions = state.sessions.filter((s) => s.userId !== user.id);
      rateLimitClear(state, key);
      return json(200, { ok: true, message: 'Senha redefinida. Entre com a nova senha.' });
    }

    if (method === 'POST' && seg === 'auth/register-invite') {
      const code = String((body && body.code) || '');
      const key = `invite:${ip}`;
      rateLimit(state, key);
      const generic = () => new HttpError(400, 'Convite inválido ou expirado', 'invalid_invite', { persist: true });
      if (!code) throw generic();
      const invite = state.invites.find((i) => i.codeHash === hashCode(code));
      if (!invite || invite.usedAt || new Date(invite.expiresAt).getTime() <= nowMs()) throw generic();
      const name = reqStr(body, 'name', 'nome');
      const email = normEmail(body);
      const password = validPassword(body);
      if (invite.email && invite.email !== email) throw bad('Este convite foi emitido para outro e-mail');
      if (state.users.some((u) => u.email === email)) throw conflict('Este e-mail já está cadastrado');
      const company = state.companies.find((c) => c.id === invite.companyId);
      if (!company) throw generic();
      const user = {
        id: id('usr'), companyId: company.id, name, email, role: invite.role, active: true,
        passwordHash: await hashPassword(password), recoveryCodes: [],
        createdAt: nowIso(), updatedAt: nowIso(),
      };
      const recoveryCodes = makeRecoveryCodes(user);
      invite.usedAt = nowIso();
      invite.usedBy = user.id;
      state.users.push(user);
      rateLimitClear(state, key);
      const token = createSession(state, user);
      return json(201, { user: publicUser(user), company: publicCompany(company), recoveryCodes },
        { 'set-cookie': sessionCookie(token, req) });
    }

    // ---- everything below requires a session ----
    const ctx = requireAuth(state, req);
    const companyId = ctx.company.id;

    if (method === 'GET' && seg === 'auth/me') {
      return json(200, { user: publicUser(ctx.user), company: publicCompany(ctx.company) });
    }

    if (method === 'POST' && seg === 'auth/recovery-codes') {
      const password = typeof body.password === 'string' ? body.password : '';
      if (!(await verifyPassword(password, ctx.user.passwordHash))) {
        throw new HttpError(401, 'Senha inválida', 'invalid_credentials');
      }
      const recoveryCodes = makeRecoveryCodes(ctx.user);
      ctx.user.updatedAt = nowIso();
      return json(200, { recoveryCodes });
    }

    if (method === 'PATCH' && seg === 'company') {
      requireRole(ctx, ['gestor']);
      if (body.name !== undefined) ctx.company.name = reqStr(body, 'name', 'nome da empresa');
      if (body.capacityAddresses !== undefined) {
        ctx.company.capacityAddresses = Math.max(1, Math.floor(num(body.capacityAddresses, 'capacityAddresses', { min: 1 })));
      }
      ctx.company.updatedAt = nowIso();
      return json(200, { company: publicCompany(ctx.company) });
    }

    // ---- invites & users ----
    if (method === 'POST' && seg === 'invites') {
      requireRole(ctx, ['gestor']);
      const role = reqStr(body, 'role', 'perfil');
      if (!ROLES.includes(role)) throw bad(`Perfil inválido: ${role}`);
      let email = null;
      if (body.email) { email = normEmail(body); }
      const code = randomCode(4, 4);
      const invite = {
        id: id('inv'), companyId, role, email, codeHash: hashCode(code),
        expiresAt: new Date(nowMs() + INVITE_DAYS * 86400 * 1000).toISOString(),
        usedAt: null, usedBy: null, createdBy: ctx.user.id, createdAt: nowIso(),
      };
      state.invites.push(invite);
      return json(201, { code, inviteCode: code, invite: publicInvite(invite, nowMs()) });
    }
    if (method === 'GET' && seg === 'invites') {
      requireRole(ctx, ['gestor']);
      const invites = companyRows(state, 'invites', companyId).sort(byCreatedDesc)
        .map((i) => publicInvite(i, nowMs()));
      return json(200, { invites });
    }
    if (method === 'GET' && seg === 'users') {
      requireRole(ctx, ['gestor']);
      const users = companyRows(state, 'users', companyId)
        .sort((a, b) => a.name.localeCompare(b.name)).map(publicUser);
      return json(200, { users });
    }
    if (method === 'PATCH' && segments[0] === 'users' && segments.length === 2) {
      requireRole(ctx, ['gestor']);
      const target = state.users.find((u) => u.id === segments[1] && u.companyId === companyId);
      if (!target) throw notFound('Usuário não encontrado');
      const nextRole = body.role !== undefined ? reqStr(body, 'role', 'perfil') : target.role;
      if (!ROLES.includes(nextRole)) throw bad(`Perfil inválido: ${nextRole}`);
      const nextActive = body.active !== undefined ? Boolean(body.active) : target.active;
      const losingGestor = target.role === 'gestor' && target.active && (nextRole !== 'gestor' || !nextActive);
      if (losingGestor) {
        const activeGestores = state.users.filter((u) => u.companyId === companyId && u.role === 'gestor' && u.active).length;
        if (activeGestores <= 1) throw conflict('A empresa precisa de pelo menos um gestor ativo');
      }
      target.role = nextRole;
      target.active = nextActive;
      target.updatedAt = nowIso();
      if (!nextActive) state.sessions = state.sessions.filter((s) => s.userId !== target.id);
      return json(200, { user: publicUser(target) });
    }

    // ---- bootstrap / kpis / notifications ----
    if (method === 'GET' && seg === 'bootstrap') {
      return json(200, {
        user: publicUser(ctx.user),
        company: publicCompany(ctx.company),
        materials: companyRows(state, 'materials', companyId).map(publicMaterial),
        equipment: companyRows(state, 'equipment', companyId).map(publicEquipment),
        checklists: companyRows(state, 'checklists', companyId).sort(byCreatedDesc).map(publicChecklist),
        anomalies: companyRows(state, 'anomalies', companyId).sort(byCreatedDesc).map(publicAnomaly),
        kpis: computeKpis(state, ctx.company),
        notifications: state.notifications
          .filter((n) => n.companyId === companyId && n.userId === ctx.user.id)
          .sort(byCreatedDesc).slice(0, 50).map(publicNotification),
        movements: companyRows(state, 'movements', companyId).sort(byCreatedDesc).slice(0, 200).map(publicMovement),
      });
    }
    if (method === 'GET' && seg === 'kpis') {
      return json(200, computeKpis(state, ctx.company));
    }
    if (method === 'GET' && seg === 'notifications') {
      const notifications = state.notifications
        .filter((n) => n.companyId === companyId && n.userId === ctx.user.id)
        .sort(byCreatedDesc).slice(0, 100).map(publicNotification);
      return json(200, { notifications, unread: notifications.filter((n) => !n.readAt).length });
    }
    if (method === 'POST' && seg === 'notifications/read') {
      const ids = Array.isArray(body.ids) ? new Set(body.ids) : null;
      let updated = 0;
      for (const n of state.notifications) {
        if (n.companyId === companyId && n.userId === ctx.user.id && !n.readAt && (!ids || ids.has(n.id))) {
          n.readAt = nowIso();
          updated++;
        }
      }
      return json(200, { ok: true, updated });
    }

    // ---- materials ----
    if (method === 'GET' && seg === 'materials') {
      const q = String(query.q || '').trim().toLowerCase();
      let materials = companyRows(state, 'materials', companyId);
      if (q) {
        materials = materials.filter((m) => [m.id, m.code, m.name, m.lot, addressText(m.address)]
          .some((v) => String(v || '').toLowerCase().includes(q)));
      }
      materials = materials.sort((a, b) => a.code.localeCompare(b.code)).map(publicMaterial);
      return json(200, { materials });
    }
    if (method === 'POST' && seg === 'materials/import') {
      requireRole(ctx, ['gestor']);
      const csv = typeof body.csv === 'string' ? body.csv : '';
      if (!csv.trim()) throw bad('Envie o conteúdo CSV no campo csv');
      const rows = parseCsv(csv);
      if (rows.length < 2) throw bad('CSV precisa de cabeçalho e pelo menos uma linha');
      const header = rows[0].map((h) => h.trim());
      const required = ['code', 'name'];
      for (const col of required) if (!header.includes(col)) throw bad(`Coluna obrigatória ausente no CSV: ${col}`);
      const imported = [];
      const errors = [];
      rows.slice(1).forEach((cells, idx) => {
        const line = idx + 2;
        const input = {};
        header.forEach((h, i) => { input[h] = (cells[i] || '').trim(); });
        try {
          const material = buildMaterial(state, companyId, {
            code: input.code, name: input.name, lot: input.lot || '',
            quantity: input.quantity === '' || input.quantity === undefined ? 0 : input.quantity,
            unit: input.unit || 'un',
            unitWeightKg: input.unitWeightKg === '' || input.unitWeightKg === undefined ? undefined : input.unitWeightKg,
            totalWeightKg: input.totalWeightKg !== undefined && input.totalWeightKg !== '' ? input.totalWeightKg : (input.peso !== undefined && input.peso !== '' ? input.peso : (input.weight !== undefined && input.weight !== '' ? input.weight : undefined)),
            address: input.address || '', status: input.status || 'disponivel',
            expiresAt: input.expiresAt || null,
          });
          state.materials.push(material);
          imported.push(publicMaterial(material));
        } catch (err) {
          errors.push({ line, error: err.message });
        }
      });
      return json(200, { imported: imported.length, skipped: errors.length, errors, materials: imported });
    }
    if (method === 'POST' && seg === 'materials') {
      requireRole(ctx, ['gestor']);
      const material = buildMaterial(state, companyId, body);
      state.materials.push(material);
      return json(201, { material: publicMaterial(material) });
    }
    if (segments[0] === 'materials' && segments.length === 2 && (method === 'PATCH' || method === 'DELETE')) {
      requireRole(ctx, ['gestor']);
      const idx = state.materials.findIndex((m) => m.id === segments[1] && m.companyId === companyId);
      if (idx === -1) throw notFound('Material não encontrado');
      if (method === 'DELETE') {
        const [removed] = state.materials.splice(idx, 1);
        return json(200, { ok: true, deleted: removed.id });
      }
      const material = buildMaterial(state, companyId, body, state.materials[idx]);
      return json(200, { material: publicMaterial(material) });
    }

    // ---- equipment ----
    if (method === 'GET' && seg === 'equipment') {
      const equipment = companyRows(state, 'equipment', companyId)
        .sort((a, b) => a.code.localeCompare(b.code)).map(publicEquipment);
      return json(200, { equipment });
    }
    if (method === 'POST' && seg === 'equipment') {
      requireRole(ctx, ['gestor']);
      const equipment = buildEquipment(state, companyId, body);
      state.equipment.push(equipment);
      return json(201, { equipment: publicEquipment(equipment) });
    }
    if (segments[0] === 'equipment' && segments.length === 2 && (method === 'PATCH' || method === 'DELETE')) {
      requireRole(ctx, ['gestor']);
      const idx = state.equipment.findIndex((e) => e.id === segments[1] && e.companyId === companyId);
      if (idx === -1) throw notFound('Equipamento não encontrado');
      if (method === 'DELETE') {
        const [removed] = state.equipment.splice(idx, 1);
        return json(200, { ok: true, deleted: removed.id });
      }
      const equipment = buildEquipment(state, companyId, body, state.equipment[idx]);
      return json(200, { equipment: publicEquipment(equipment) });
    }

    // ---- checklists ----
    if (method === 'GET' && seg === 'checklists/reports') {
      requireRole(ctx, ['gestor', 'responsavel']);
      const checklists = companyRows(state, 'checklists', companyId);
      const byEquipment = {};
      for (const c of checklists) {
        const key = c.equipmentId || 'sem_equipamento';
        if (!byEquipment[key]) {
          byEquipment[key] = {
            equipmentId: c.equipmentId, equipmentCode: c.equipmentCode, equipmentName: c.equipmentName,
            total: 0, pending: 0, completed: 0, nonConformities: 0,
          };
        }
        byEquipment[key].total++;
        if (c.status === 'pendente') byEquipment[key].pending++;
        if (c.status === 'concluido') byEquipment[key].completed++;
        byEquipment[key].nonConformities += c.nonConformities ? c.nonConformities.length : 0;
      }
      const recentNonConformities = checklists
        .filter((c) => c.nonConformities && c.nonConformities.length)
        .sort(byCreatedDesc)
        .flatMap((c) => c.nonConformities.map((nc) => ({
          checklistId: c.id, checklistTitle: c.title, equipmentCode: c.equipmentCode,
          itemId: nc.itemId, label: nc.label, note: nc.note,
          submittedBy: c.submittedBy, submittedAt: c.submittedAt,
        })))
        .slice(0, 50);
      return json(200, {
        total: checklists.length,
        pending: checklists.filter((c) => c.status === 'pendente').length,
        completed: checklists.filter((c) => c.status === 'concluido').length,
        overdue: checklists.filter((c) => c.status === 'pendente' && c.dueAt && new Date(c.dueAt).getTime() < nowMs()).length,
        nonConformities: checklists.reduce((s, c) => s + (c.nonConformities ? c.nonConformities.length : 0), 0),
        byEquipment: Object.values(byEquipment),
        recentNonConformities,
      });
    }
    if (method === 'GET' && seg === 'checklists') {
      const checklists = companyRows(state, 'checklists', companyId).sort(byCreatedDesc).map(publicChecklist);
      return json(200, { checklists });
    }
    if (method === 'POST' && seg === 'checklists') {
      requireRole(ctx, ['gestor']);
      const equipmentRef = String(body.equipmentId || body.equipment || body.equipamento || '').trim();
      if (!equipmentRef) throw bad('Campo obrigatório: equipamento');
      const normRef = equipmentRef.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const equipment = state.equipment.find((e) => e.companyId === companyId && (
        e.id === equipmentRef ||
        String(e.code || '').toLowerCase() === normRef ||
        String(e.name || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '') === normRef
      ));
      if (!equipment) throw notFound(`Equipamento não encontrado: ${equipmentRef}`);
      const title = reqStr(body, 'title', 'título');
      if (!Array.isArray(body.items) || body.items.length === 0) throw bad('Informe pelo menos um item do checklist');
      const items = body.items.map((item) => {
        const label = typeof item === 'string' ? item.trim()
          : String((item && (item.label || item.title || item.text)) || '').trim();
        if (!label) throw bad('Item de checklist sem texto');
        return { id: (item && item.id) || id('item'), label };
      });
      let assignedTo = null;
      if (body.assignedTo) {
        const assignee = state.users.find((u) => u.id === body.assignedTo && u.companyId === companyId && u.active);
        if (!assignee) throw bad('Responsável pelo checklist não encontrado nesta empresa');
        assignedTo = assignee.id;
      }
      const checklist = {
        id: id('chk'), companyId, equipmentId: equipment.id,
        equipmentCode: equipment.code, equipmentName: equipment.name, title, items,
        assignedTo, dueAt: optDate(body.dueAt, 'dueAt'), status: 'pendente',
        answers: [], nonConformities: [], notes: '', submittedBy: null, submittedAt: null,
        demo: false, createdBy: ctx.user.id, createdAt: nowIso(), updatedAt: nowIso(),
      };
      state.checklists.push(checklist);
      return json(201, { checklist: publicChecklist(checklist) });
    }
    if (method === 'POST' && segments[0] === 'checklists' && segments.length === 3 && segments[2] === 'submit') {
      const checklist = state.checklists.find((c) => c.id === segments[1] && c.companyId === companyId);
      if (!checklist) throw notFound('Checklist não encontrado');
      if (checklist.status === 'concluido') throw conflict('Este checklist já foi enviado');
      if (!Array.isArray(body.answers)) throw bad('Informe as respostas (answers)');
      const answerByItem = new Map();
      for (const a of body.answers) {
        const itemId = isObj(a) ? (a.itemId || a.id) : null;
        const ok = isObj(a) ? (typeof a.ok === 'boolean' ? a.ok
          : a.answer === 'ok' ? true : a.answer === 'nao_ok' ? false : undefined) : undefined;
        if (!itemId || typeof ok !== 'boolean') {
          throw bad('Cada resposta precisa de itemId e ok (true/false)');
        }
        answerByItem.set(itemId, { ...a, itemId, ok });
      }
      const answers = checklist.items.map((item) => {
        const a = answerByItem.get(item.id);
        if (!a) throw bad(`Resposta faltando para o item: ${item.label}`);
        return { itemId: item.id, label: item.label, ok: a.ok, note: optStr(a, 'note') };
      });
      checklist.answers = answers;
      checklist.nonConformities = answers.filter((a) => !a.ok)
        .map((a) => ({ itemId: a.itemId, label: a.label, note: a.note }));
      checklist.notes = optStr(body, 'notes');
      checklist.status = 'concluido';
      checklist.submittedBy = ctx.user.id;
      checklist.submittedAt = nowIso();
      checklist.updatedAt = nowIso();
      return json(200, { checklist: publicChecklist(checklist) });
    }

    // ---- anomalies ----
    if (method === 'GET' && seg === 'anomalies') {
      const anomalies = companyRows(state, 'anomalies', companyId).sort(byCreatedDesc).map(publicAnomaly);
      return json(200, { anomalies });
    }
    if (method === 'POST' && seg === 'anomalies') {
      const title = reqStr(body, 'title', 'título');
      const priority = optStr(body, 'priority', 'media') || 'media';
      if (!PRIORITIES.includes(priority)) throw bad(`Prioridade inválida: ${priority}`);
      let equipmentId = null;
      if (body.equipmentId) {
        const eq = state.equipment.find((e) => e.id === body.equipmentId && e.companyId === companyId);
        if (!eq) throw notFound('Equipamento não encontrado');
        equipmentId = eq.id;
      }
      let materialId = null;
      if (body.materialId) {
        const mat = state.materials.find((m) => m.id === body.materialId && m.companyId === companyId);
        if (!mat) throw notFound('Material não encontrado');
        materialId = mat.id;
      }
      let responsibleId = null;
      if (body.responsibleId) {
        const resp = state.users.find((u) => u.id === body.responsibleId && u.companyId === companyId && u.active);
        if (!resp) throw bad('Responsável não encontrado nesta empresa');
        responsibleId = resp.id;
      }
      const anomaly = {
        id: id('ano'), companyId, title,
        type: optStr(body, 'type', 'geral') || 'geral',
        area: optStr(body, 'area'),
        equipmentId, materialId, lot: optStr(body, 'lot'),
        description: optStr(body, 'description'),
        priority, status: 'aberta', responsibleId, demo: false,
        createdBy: ctx.user.id, createdAt: nowIso(), updatedAt: nowIso(),
        acceptedBy: null, acceptedAt: null, acceptSeconds: null,
        startedBy: null, startedAt: null, resolvedBy: null, resolvedAt: null,
        resolveSeconds: null, resolutionSeconds: null, cause: '', action: '',
        events: [{ type: 'created', by: ctx.user.id, at: nowIso(), note: '' }],
      };
      state.anomalies.push(anomaly);
      const targets = state.users
        .filter((u) => u.companyId === companyId && u.active
          && (u.role === 'gestor' || u.role === 'responsavel') && u.id !== ctx.user.id)
        .map((u) => u.id);
      if (responsibleId && responsibleId !== ctx.user.id) targets.push(responsibleId);
      notify(state, companyId, targets, 'anomaly_created', 'Nova anomalia',
        `${title} (${priority})${anomaly.area ? ` — ${anomaly.area}` : ''}`, 'anomaly', anomaly.id);
      return json(201, { anomaly: publicAnomaly(anomaly) });
    }
    if (method === 'POST' && segments[0] === 'anomalies' && segments.length === 3
      && ['accept', 'start', 'resolve'].includes(segments[2])) {
      requireRole(ctx, ['responsavel', 'gestor']);
      const anomaly = state.anomalies.find((a) => a.id === segments[1] && a.companyId === companyId);
      if (!anomaly) throw notFound('Anomalia não encontrada');
      const action = segments[2];
      if (action === 'accept') {
        if (anomaly.status !== 'aberta') throw conflict('Só é possível aceitar uma anomalia aberta');
        anomaly.status = 'aceita';
        anomaly.acceptedBy = ctx.user.id;
        anomaly.acceptedAt = nowIso();
        anomaly.acceptSeconds = Math.max(0, Math.round((nowMs() - new Date(anomaly.createdAt).getTime()) / 1000));
        if (!anomaly.responsibleId) anomaly.responsibleId = ctx.user.id;
        anomaly.events.push({ type: 'accepted', by: ctx.user.id, at: nowIso(), note: '' });
        if (anomaly.createdBy !== ctx.user.id) {
          notify(state, companyId, [anomaly.createdBy], 'anomaly_accepted', 'Anomalia aceita',
            anomaly.title, 'anomaly', anomaly.id);
        }
      } else if (action === 'start') {
        if (anomaly.status !== 'aceita') throw conflict('Aceite a anomalia antes de iniciar o atendimento');
        anomaly.status = 'em_andamento';
        anomaly.startedBy = ctx.user.id;
        anomaly.startedAt = nowIso();
        anomaly.events.push({ type: 'started', by: ctx.user.id, at: nowIso(), note: '' });
      } else {
        if (!['aceita', 'em_andamento'].includes(anomaly.status)) {
          throw conflict('Aceite a anomalia antes de resolver');
        }
        anomaly.cause = reqStr(body, 'cause', 'causa');
        anomaly.action = reqStr(body, 'action', 'ação corretiva');
        anomaly.status = 'resolvida';
        anomaly.resolvedBy = ctx.user.id;
        anomaly.resolvedAt = nowIso();
        anomaly.resolveSeconds = Math.max(0, Math.round((nowMs() - new Date(anomaly.createdAt).getTime()) / 1000));
        anomaly.resolutionSeconds = anomaly.resolveSeconds;
        anomaly.events.push({ type: 'resolved', by: ctx.user.id, at: nowIso(), note: anomaly.action });
        if (anomaly.createdBy !== ctx.user.id) {
          notify(state, companyId, [anomaly.createdBy], 'anomaly_resolved', 'Anomalia resolvida',
            anomaly.title, 'anomaly', anomaly.id);
        }
      }
      anomaly.updatedAt = nowIso();
      return json(200, { anomaly: publicAnomaly(anomaly) });
    }

    // ---- movements ----
    if (method === 'GET' && seg === 'movements') {
      const movements = companyRows(state, 'movements', companyId).sort(byCreatedDesc).map(publicMovement);
      return json(200, { movements });
    }
    if (method === 'POST' && seg === 'movements') {
      const materialId = reqStr(body, 'materialId', 'material');
      const material = state.materials.find((m) => m.id === materialId && m.companyId === companyId);
      if (!material) throw notFound('Material não encontrado');
      const type = reqStr(body, 'type', 'tipo');
      if (!MOVEMENT_TYPES.includes(type)) throw bad(`Tipo de movimentação inválido: ${type}`);
      const quantity = num(body.quantity, 'quantity', { min: 0 });
      if (type !== 'ajuste' && quantity <= 0) throw bad('Quantidade deve ser maior que zero');
      if (type === 'entrada') material.quantity = round3(material.quantity + quantity);
      else if (type === 'saida') {
        if (quantity > material.quantity) {
          throw bad(`Saldo insuficiente: disponível ${material.quantity} ${material.unit}`);
        }
        material.quantity = round3(material.quantity - quantity);
      } else if (type === 'ajuste') {
        material.quantity = quantity;
      } else if (type === 'transferencia' && body.to !== undefined && body.to !== '') {
        material.address = normalizeAddress(body.to);
      }
      material.updatedAt = nowIso();
      const movement = {
        id: id('mov'), companyId, materialId: material.id,
        materialCode: material.code, materialName: material.name,
        type, quantity,
        from: body.from !== undefined ? (typeof body.from === 'string' ? body.from : addressText(normalizeAddress(body.from))) : '',
        to: body.to !== undefined ? (typeof body.to === 'string' ? body.to : addressText(normalizeAddress(body.to))) : '',
        note: optStr(body, 'note'), balanceAfter: material.quantity,
        by: ctx.user.id, demo: false, createdAt: nowIso(),
      };
      state.movements.push(movement);
      return json(201, { movement: publicMovement(movement), material: publicMaterial(material) });
    }

    // ---- seed ----
    if (method === 'POST' && seg === 'seed') {
      requireRole(ctx, ['gestor']);
      const result = seedDemo(state, ctx);
      return json(result.seeded ? 201 : 200, { ok: true, ...result });
    }

    throw notFound('Rota não encontrada');
  }

  async function handle(req) {
    const method = String(req.method || 'GET').toUpperCase();
    let path = String(req.path || '/');
    const query = { ...(req.query || {}) };
    const qIndex = path.indexOf('?');
    if (qIndex >= 0) {
      const params = new URLSearchParams(path.slice(qIndex + 1));
      for (const [k, v] of params) if (query[k] === undefined) query[k] = v;
      path = path.slice(0, qIndex);
    }
    path = path.replace(/\/+$/, '') || '/';
    const headers = {};
    for (const [k, v] of Object.entries(req.headers || {})) headers[k.toLowerCase()] = v;
    let body = req.body;
    if (typeof body === 'string' && body.trim()
      && !['GET', 'HEAD', 'OPTIONS'].includes(method)
      && !(headers['content-type'] || '').includes('application/json')) {
      return json(415, { error: 'Content-Type deve ser application/json', code: 'unsupported_media_type' });
    }
    if (typeof body === 'string') {
      if (!body.trim()) body = {};
      else {
        try { body = JSON.parse(body); } catch {
          return json(400, { error: 'JSON inválido no corpo da requisição', code: 'invalid_json' });
        }
      }
    }
    if (!isObj(body)) body = {};
    const normalized = { method, path, query, headers, body, ip: req.ip };

    if (method === 'GET' && (path === '/api/health' || path === '/health')) {
      try {
        if (typeof store.ping === 'function') await store.ping();
        return json(200, {
          ok: true, status: 'ok', service: 'armazem-3d-sistema',
          storage: store.kind, database: store.kind === 'postgres' ? 'ok' : store.kind,
          version: 1, time: nowIso(),
        });
      } catch (err) {
        const safe = sanitizeError(err);
        console.error(`[armazem-3d] health falhou (${safe.code}): ${safe.message}`);
        return json(503, {
          ok: false, status: 'error', service: 'armazem-3d-sistema',
          storage: store.kind, database: 'error', code: 'database_unavailable',
          error: 'Banco de dados indisponível', version: 1, time: nowIso(),
        });
      }
    }
    if (!path.startsWith('/api/')) {
      return json(404, { error: 'Rota não encontrada', code: 'not_found' });
    }
    const segments = path.slice('/api/'.length).split('/').filter(Boolean).map(decodeURIComponent);
    try {
      checkCsrf(normalized);
      return await store.transact((state) => route(state, { ...normalized, segments }));
    } catch (err) {
      if (err instanceof HttpError) {
        return json(err.status, { error: err.message, code: err.code });
      }
      const safe = sanitizeError(err); console.error(`[armazem-3d] erro interno (${safe.code}) em ${method} ${path}: ${safe.message}`);
      return json(500, { error: 'Erro interno do servidor', code: 'internal' });
    }
  }

  return { handle, store };
}

module.exports = { createApp, HttpError, ROLES, EQUIPMENT_TYPES };
