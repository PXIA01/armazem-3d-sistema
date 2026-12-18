'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { FileStore, PostgresStore } = require('../lib/store');
const { makeClient, registerCompany } = require('./helpers');

test('FileStore persiste entre instâncias (DATA_FILE)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'armazem-'));
  const file = path.join(dir, 'data.json');
  const c1 = makeClient({ store: new FileStore(file) });
  await registerCompany(c1);
  await c1.post('/api/materials', { code: 'F1', name: 'Persistido', quantity: 3 });
  assert.ok(fs.existsSync(file));
  // Nova instância lendo o mesmo arquivo: login e dados continuam lá.
  const c2 = makeClient({ store: new FileStore(file) });
  const login = await c2.post('/api/auth/login', { email: 'gestora@teste.com', password: 'senha-forte-1' });
  assert.equal(login.status, 200);
  const materials = await c2.get('/api/materials');
  assert.equal(materials.body.materials.length, 1);
  assert.equal(materials.body.materials[0].code, 'F1');
  fs.rmSync(dir, { recursive: true, force: true });
});

// Fake do cliente pg: entende exatamente as queries do PostgresStore e
// mantém o documento JSONB em memória, com BEGIN/COMMIT/ROLLBACK reais
// o suficiente para provar commit e rollback.
class FakePgClient {
  constructor() { this.doc = null; this.snapshot = null; this.queries = []; }
  async query(sql, params = []) {
    this.queries.push(sql.split(' ')[0]);
    if (sql === 'BEGIN') { this.snapshot = this.doc ? structuredClone(this.doc) : null; return { rows: [] }; }
    if (sql === 'COMMIT') { this.snapshot = null; return { rows: [] }; }
    if (sql === 'ROLLBACK') { if (this.snapshot !== null || this.doc) this.doc = this.snapshot; this.snapshot = null; return { rows: [] }; }
    if (sql.startsWith('CREATE TABLE')) return { rows: [] };
    if (sql.startsWith('INSERT INTO')) {
      if (!this.doc) this.doc = JSON.parse(params[1]);
      return { rows: [] };
    }
    if (sql.startsWith('SELECT')) return { rows: [{ doc: structuredClone(this.doc) }] };
    if (sql.startsWith('UPDATE')) { this.doc = JSON.parse(params[1]); return { rows: [] }; }
    throw new Error(`Query não suportada pelo fake: ${sql}`);
  }
}

test('PostgresStore (fake pg): documento JSONB, transação e rollback', async () => {
  const fake = new FakePgClient();
  const store = new PostgresStore({ client: fake });
  assert.equal(store.kind, 'postgres');
  const c = makeClient({ store });
  const reg = await registerCompany(c);
  assert.ok(fake.doc, 'documento gravado no "Postgres"');
  assert.equal(fake.doc.companies.length, 1);
  assert.equal(fake.doc.users[0].email, 'gestora@teste.com');
  assert.ok(fake.queries.includes('BEGIN') && fake.queries.includes('COMMIT'));
  // Erro de validação não grava nada (rollback): material duplicado.
  await c.post('/api/materials', { code: 'P1', name: 'Um' });
  const revBefore = fake.doc.rev;
  const dup = await c.post('/api/materials', { code: 'P1', name: 'Duplicado' });
  assert.equal(dup.status, 409);
  assert.equal(fake.doc.materials.length, 1);
  assert.equal(fake.doc.rev, revBefore);
  // Segunda "instância" sobre o mesmo banco enxerga os dados.
  const c2 = makeClient({ store: new PostgresStore({ client: fake }) });
  const login = await c2.post('/api/auth/login', { email: 'gestora@teste.com', password: 'senha-forte-1' });
  assert.equal(login.status, 200);
  assert.equal(login.body.company.id, reg.company.id);
});

test('Netlify Function: handler responde /api/health e fluxo com cookie', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'armazem-netlify-'));
  process.env.DATA_FILE = path.join(dir, 'data.json');
  delete process.env.DATABASE_URL;
  delete require.cache[require.resolve('../netlify/functions/api')];
  const { handler } = require('../netlify/functions/api');
  const health = await handler({
    httpMethod: 'GET', path: '/api/health', headers: {}, queryStringParameters: {}, body: '',
  });
  assert.equal(health.statusCode, 200);
  assert.equal(JSON.parse(health.body).ok, true);
  const register = await handler({
    httpMethod: 'POST', path: '/.netlify/functions/api/auth/register',
    headers: { 'content-type': 'application/json', host: 'exemplo.netlify.app' },
    queryStringParameters: {},
    body: JSON.stringify({ companyName: 'Via Netlify', name: 'N', email: 'n@teste.com', password: 'senha-forte-1' }),
  });
  assert.equal(register.statusCode, 201);
  const cookie = register.headers['set-cookie'].split(';')[0];
  const me = await handler({
    httpMethod: 'GET', path: '/api/auth/me',
    headers: { cookie, host: 'exemplo.netlify.app' }, queryStringParameters: {}, body: '',
  });
  assert.equal(me.statusCode, 200);
  assert.equal(JSON.parse(me.body).user.email, 'n@teste.com');
  delete process.env.DATA_FILE;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('server.js serve API e estáticos de public/ (fixture temporária)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'armazem-public-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<h1>Armazém 3D</h1>');
  const { createServer } = require('../server');
  const { MemoryStore } = require('../lib/store');
  const { createApp } = require('../lib/app');
  const app = createApp({ store: new MemoryStore(), env: {}, secureCookie: false });
  const { server } = createServer({ app, publicDir: dir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(health.ok, true);
    const home = await (await fetch(`${base}/`)).text();
    assert.match(home, /Armazém 3D/);
    const spa = await (await fetch(`${base}/rota/da/spa`)).text();
    assert.match(spa, /Armazém 3D/);
    const traversal = await fetch(`${base}/../server.js`);
    assert.ok(!(await traversal.text()).includes('createServer'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
