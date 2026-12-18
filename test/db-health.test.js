'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PostgresStore, sanitizeConnectionString, sanitizeError } = require('../lib/store');
const { makeClient, registerCompany } = require('./helpers');

test('sanitiza DATABASE_URL colada com psql, aspas, espaços e parâmetros Neon', () => {
  const raw = "  psql 'postgresql://user:secret@ep-example.neon.tech/db?sslmode=require&channel_binding=require'  ";
  const clean = sanitizeConnectionString(raw);
  assert.match(clean, /^postgresql:\/\/user:secret@ep-example\.neon\.tech\/db/);
  assert.doesNotMatch(clean, /psql|channel_binding|sslmode/);
  assert.equal(
    sanitizeConnectionString('DATABASE_URL="postgresql://u:p@host/db"\n'),
    'postgresql://u:p@host/db'
  );
  assert.equal(sanitizeConnectionString(''), '');
});

test('sanitizeError nunca expõe connection string ou senha', () => {
  const safe = sanitizeError(new Error('falha postgresql://u:segredo@host/db password=segredo'));
  assert.doesNotMatch(safe.message, /segredo|postgresql:\/\//);
});

class FakePgClient {
  constructor({ failPing = false } = {}) { this.doc = null; this.snapshot = null; this.failPing = failPing; this.queries = []; }
  async query(sql, params = []) {
    this.queries.push(sql);
    if (sql.startsWith('SELECT 1')) {
      if (this.failPing) { const e = new Error('connection refused postgresql://u:segredo@host/db'); e.code = 'ECONNREFUSED'; throw e; }
      return { rows: [{ ok: 1 }] };
    }
    if (sql === 'BEGIN') { this.snapshot = this.doc ? structuredClone(this.doc) : null; return { rows: [] }; }
    if (sql === 'COMMIT') { this.snapshot = null; return { rows: [] }; }
    if (sql === 'ROLLBACK') { this.doc = this.snapshot; this.snapshot = null; return { rows: [] }; }
    if (sql.startsWith('CREATE TABLE')) return { rows: [] };
    if (sql.startsWith('INSERT INTO')) { if (!this.doc) this.doc = JSON.parse(params[1]); return { rows: [] }; }
    if (sql.startsWith('SELECT')) return { rows: [{ doc: structuredClone(this.doc) }] };
    if (sql.startsWith('UPDATE')) { this.doc = JSON.parse(params[1]); return { rows: [] }; }
    throw new Error(sql);
  }
}

test('health consulta Postgres de verdade e cadastro/login funcionam no fake', async () => {
  const fake = new FakePgClient();
  const c = makeClient({ store: new PostgresStore({ client: fake }) });
  const health = await c.get('/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.database, 'ok');
  assert.ok(fake.queries.some((q) => q.startsWith('SELECT 1')));
  await registerCompany(c);
  const c2 = makeClient({ store: new PostgresStore({ client: fake }) });
  const login = await c2.post('/api/auth/login', { email: 'gestora@teste.com', password: 'senha-forte-1' });
  assert.equal(login.status, 200);
});

test('health retorna 503 sem segredo quando Postgres falha', async () => {
  const fake = new FakePgClient({ failPing: true });
  const c = makeClient({ store: new PostgresStore({ client: fake }) });
  const health = await c.get('/api/health');
  assert.equal(health.status, 503);
  assert.equal(health.body.ok, false);
  assert.equal(health.body.database, 'error');
  assert.doesNotMatch(JSON.stringify(health.body), /segredo|postgresql:\/\//);
});

test('Netlify empacota pg como external e inclui lib', () => {
  const toml = fs.readFileSync(path.join(__dirname, '..', 'netlify.toml'), 'utf8');
  assert.match(toml, /external_node_modules\s*=\s*\["pg"\]/);
  assert.match(toml, /included_files\s*=\s*\["lib\/\*\*"\]/);
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'netlify', 'functions', 'api.js')));
});
