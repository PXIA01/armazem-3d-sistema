'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeClient, registerCompany, inviteAndRegister } = require('./helpers');

test('health público', async () => {
  const c = makeClient();
  const res = await c.get('/api/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.storage, 'memory');
});

test('register cria empresa+gestor, 8 códigos, cookie HttpOnly, sem segredos', async () => {
  const c = makeClient();
  const res = await c.post('/api/auth/register', {
    companyName: 'ACME Log', name: 'Ana', email: 'ANA@acme.com', password: 'senha-forte-1',
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.user.role, 'gestor');
  assert.equal(res.body.user.email, 'ana@acme.com');
  assert.equal(res.body.company.name, 'ACME Log');
  assert.equal(res.body.recoveryCodes.length, 8);
  assert.match(res.headers['set-cookie'], /HttpOnly/);
  assert.match(res.headers['set-cookie'], /SameSite=Lax/);
  const raw = JSON.stringify(res.body);
  assert.ok(!raw.includes('passwordHash') && !raw.includes('scrypt$') && !raw.includes('tokenHash'));
  const me = await c.get('/api/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.body.user.email, 'ana@acme.com');
});

test('register valida e-mail duplicado e senha curta', async () => {
  const c = makeClient();
  await registerCompany(c);
  const dup = await c.fork().post('/api/auth/register', {
    companyName: 'Outra', name: 'B', email: 'gestora@teste.com', password: 'senha-forte-1',
  });
  assert.equal(dup.status, 409);
  const weak = await c.fork().post('/api/auth/register', {
    companyName: 'Outra', name: 'B', email: 'b@teste.com', password: 'curta',
  });
  assert.equal(weak.status, 400);
});

test('login/logout/me e credencial inválida genérica', async () => {
  const c = makeClient();
  await registerCompany(c);
  await c.post('/api/auth/logout');
  assert.equal((await c.get('/api/auth/me')).status, 401);
  const badLogin = await c.post('/api/auth/login', { email: 'gestora@teste.com', password: 'errada-123' });
  assert.equal(badLogin.status, 401);
  const ghost = await c.post('/api/auth/login', { email: 'ninguem@teste.com', password: 'errada-123' });
  assert.equal(ghost.status, 401);
  assert.equal(ghost.body.error, badLogin.body.error);
  const ok = await c.post('/api/auth/login', { email: 'gestora@teste.com', password: 'senha-forte-1' });
  assert.equal(ok.status, 200);
  assert.equal((await c.get('/api/auth/me')).status, 200);
});

test('recovery-codes exige senha, invalida os antigos; reset derruba sessões e código é uso único', async () => {
  const c = makeClient();
  const reg = await registerCompany(c);
  const wrong = await c.post('/api/auth/recovery-codes', { password: 'errada-123' });
  assert.equal(wrong.status, 401);
  const regen = await c.post('/api/auth/recovery-codes', { password: 'senha-forte-1' });
  assert.equal(regen.status, 200);
  assert.equal(regen.body.recoveryCodes.length, 8);
  // código antigo não vale mais
  const oldCode = await c.fork().post('/api/auth/reset', {
    email: 'gestora@teste.com', code: reg.recoveryCodes[0], newPassword: 'nova-senha-1',
  });
  assert.equal(oldCode.status, 400);
  // código novo funciona e derruba a sessão atual
  const reset = await c.fork().post('/api/auth/reset', {
    email: 'gestora@teste.com', code: regen.body.recoveryCodes[0], newPassword: 'nova-senha-1',
  });
  assert.equal(reset.status, 200);
  assert.equal((await c.get('/api/auth/me')).status, 401);
  // mesmo código de novo: genérico
  const reuse = await c.fork().post('/api/auth/reset', {
    email: 'gestora@teste.com', code: regen.body.recoveryCodes[0], newPassword: 'outra-senha-1',
  });
  assert.equal(reuse.status, 400);
  const login = await c.post('/api/auth/login', { email: 'gestora@teste.com', password: 'nova-senha-1' });
  assert.equal(login.status, 200);
});

test('reset com e-mail inexistente é genérico', async () => {
  const c = makeClient();
  await registerCompany(c);
  const res = await c.fork().post('/api/auth/reset', {
    email: 'ninguem@teste.com', code: 'AAAA-BBBB-CCCC', newPassword: 'nova-senha-1',
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'E-mail ou código inválido');
});

test('convite: gestor cria, lista sem código, operador entra com o perfil, código é uso único', async () => {
  const gestor = makeClient();
  await registerCompany(gestor);
  const { client: operador, user } = await inviteAndRegister(gestor, { role: 'operador' });
  assert.equal(user.role, 'operador');
  assert.equal((await operador.get('/api/auth/me')).body.user.role, 'operador');
  const list = await gestor.get('/api/invites');
  assert.equal(list.status, 200);
  assert.equal(list.body.invites.length, 1);
  assert.equal(list.body.invites[0].status, 'usado');
  assert.ok(!JSON.stringify(list.body).includes('codeHash'));
  // operador não cria convite nem lista usuários
  assert.equal((await operador.post('/api/invites', { role: 'operador' })).status, 403);
  assert.equal((await operador.get('/api/users')).status, 403);
  assert.equal((await operador.get('/api/invites')).status, 403);
});

test('convite expirado e e-mail divergente são recusados', async () => {
  const gestor = makeClient();
  await registerCompany(gestor);
  const inv = await gestor.post('/api/invites', { role: 'responsavel', email: 'resp@teste.com' });
  const wrongEmail = await gestor.fork().post('/api/auth/register-invite', {
    code: inv.body.code, name: 'X', email: 'outro@teste.com', password: 'senha-forte-2',
  });
  assert.equal(wrongEmail.status, 400);
  gestor.advanceSeconds(8 * 86400); // 8 dias > validade de 7
  const expired = await gestor.fork().post('/api/auth/register-invite', {
    code: inv.body.code, name: 'Resp', email: 'resp@teste.com', password: 'senha-forte-2',
  });
  assert.equal(expired.status, 400);
  // sessão do gestor também expirou (7 dias): entra de novo para listar
  await gestor.post('/api/auth/login', { email: 'gestora@teste.com', password: 'senha-forte-1' });
  const list = await gestor.get('/api/invites');
  assert.equal(list.body.invites[0].status, 'expirado');
});

test('gestor altera perfil/ativo; último gestor não pode ser rebaixado; desativado perde sessão', async () => {
  const gestor = makeClient();
  const reg = await registerCompany(gestor);
  const { client: operador, user } = await inviteAndRegister(gestor);
  const promoted = await gestor.patch(`/api/users/${user.id}`, { role: 'responsavel' });
  assert.equal(promoted.body.user.role, 'responsavel');
  const demoteSelf = await gestor.patch(`/api/users/${reg.user.id}`, { role: 'operador' });
  assert.equal(demoteSelf.status, 409);
  const deactivate = await gestor.patch(`/api/users/${user.id}`, { active: false });
  assert.equal(deactivate.body.user.active, false);
  assert.equal((await operador.get('/api/auth/me')).status, 401);
  const users = await gestor.get('/api/users');
  assert.equal(users.body.users.length, 2);
});

test('CSRF: mutação com cookie exige JSON e Origin do mesmo host', async () => {
  const c = makeClient();
  await registerCompany(c);
  const crossOrigin = await c.post('/api/seed', {}, { origin: 'https://site-malicioso.example' });
  assert.equal(crossOrigin.status, 403);
  const sameOrigin = await c.post('/api/seed', {}, { origin: 'http://localhost' });
  assert.equal(sameOrigin.status, 201);
  const formEncoded = await c.call('POST', '/api/seed', 'a=b', { 'content-type': 'application/x-www-form-urlencoded' });
  assert.equal(formEncoded.status, 415);
});

test('rate limit de login', async () => {
  const c = makeClient({ appOptions: { rateLimit: { max: 3, windowMs: 60000 } } });
  await registerCompany(c);
  const attacker = c.fork();
  for (let i = 0; i < 3; i++) {
    assert.equal((await attacker.post('/api/auth/login', { email: 'gestora@teste.com', password: 'errada-123' })).status, 401);
  }
  const blocked = await attacker.post('/api/auth/login', { email: 'gestora@teste.com', password: 'senha-forte-1' });
  assert.equal(blocked.status, 429);
});
