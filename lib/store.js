'use strict';
/**
 * Persistence layer.
 *
 * The whole application state is one versioned JSON document:
 *   { version, rev, companies[], users[], sessions[], invites[],
 *     materials[], equipment[], checklists[], anomalies[],
 *     movements[], notifications[], rateLimits[] }
 *
 * Each array maps 1:1 to a logical relational table (see README "Modelo de
 * dados"); every row carries companyId for tenant isolation. In Postgres the
 * document lives in a single JSONB row and every request runs inside a
 * transaction with SELECT ... FOR UPDATE, so concurrent Netlify Function
 * instances cannot lose each other's writes.
 *
 * Store contract: transact(fn) where fn(state) mutates the draft state and
 * returns the handler result. On success the draft is committed. If fn throws
 * an error with `persist === true` (e.g. a rate-limit counter increment) the
 * draft is still committed before rethrowing; otherwise it is rolled back.
 */
const fs = require('node:fs');
const path = require('node:path');

function emptyState() {
  return {
    version: 1,
    rev: 0,
    companies: [],
    users: [],
    sessions: [],
    invites: [],
    materials: [],
    equipment: [],
    checklists: [],
    anomalies: [],
    movements: [],
    notifications: [],
    rateLimits: [],
  };
}

function normalizeState(raw) {
  const base = emptyState();
  if (!raw || typeof raw !== 'object') return base;
  for (const key of Object.keys(base)) {
    if (Array.isArray(base[key])) base[key] = Array.isArray(raw[key]) ? raw[key] : [];
  }
  base.version = raw.version || 1;
  base.rev = Number(raw.rev) || 0;
  return base;
}

// Serializes transactions inside one process (file/memory stores).
class Queue {
  constructor() { this.tail = Promise.resolve(); }
  run(fn) {
    const result = this.tail.then(fn, fn);
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }
}

class MemoryStore {
  constructor(initial) {
    this.kind = 'memory';
    this.state = normalizeState(initial ? structuredClone(initial) : null);
    this.queue = new Queue();
  }
  async transact(fn) {
    return this.queue.run(async () => {
      const draft = structuredClone(this.state);
      try {
        const result = await fn(draft);
        draft.rev += 1;
        this.state = draft;
        return result;
      } catch (err) {
        if (err && err.persist) { draft.rev += 1; this.state = draft; }
        throw err;
      }
    });
  }
}

class FileStore {
  constructor(file) {
    this.kind = 'file';
    this.file = file;
    this.queue = new Queue();
  }
  load() {
    try {
      return normalizeState(JSON.parse(fs.readFileSync(this.file, 'utf8')));
    } catch (err) {
      if (err.code === 'ENOENT') return emptyState();
      throw err;
    }
  }
  save(state) {
    fs.mkdirSync(path.dirname(path.resolve(this.file)), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, this.file); // atomic replace
  }
  async transact(fn) {
    return this.queue.run(async () => {
      const draft = this.load();
      try {
        const result = await fn(draft);
        draft.rev += 1;
        this.save(draft);
        return result;
      } catch (err) {
        if (err && err.persist) { draft.rev += 1; this.save(draft); }
        throw err;
      }
    });
  }
}

const TABLE = 'armazem_state';
const ROW_ID = 'main';

class PostgresStore {
  /**
   * @param {object} opts
   * @param {string} [opts.connectionString] DATABASE_URL (Neon)
   * @param {object} [opts.pool] injected pool with connect() (tests)
   * @param {object} [opts.client] injected single client with query() (tests)
   */
  constructor(opts = {}) {
    this.kind = 'postgres';
    this.connectionString = opts.connectionString;
    this.pool = opts.pool || null;
    this.injectedClient = opts.client || null;
  }
  getPool() {
    if (!this.pool) {
      // Lazy require so local file mode and tests need no installed deps.
      const { Pool } = require('pg');
      const cs = this.connectionString || '';
      const needsSsl = /sslmode=(require|verify-ca|verify-full)/.test(cs) || /neon\.tech/.test(cs);
      this.pool = new Pool({
        connectionString: cs,
        max: 3,
        ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
      });
    }
    return this.pool;
  }
  async transact(fn) {
    const client = this.injectedClient || (await this.getPool().connect());
    let finished = false;
    try {
      await client.query('BEGIN');
      await client.query(
        `CREATE TABLE IF NOT EXISTS ${TABLE} (id text PRIMARY KEY, doc jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())`
      );
      await client.query(
        `INSERT INTO ${TABLE} (id, doc) VALUES ($1, $2::jsonb) ON CONFLICT (id) DO NOTHING`,
        [ROW_ID, JSON.stringify(emptyState())]
      );
      const res = await client.query(`SELECT doc FROM ${TABLE} WHERE id = $1 FOR UPDATE`, [ROW_ID]);
      const draft = normalizeState(res.rows[0] ? res.rows[0].doc : null);
      let result;
      try {
        result = await fn(draft);
      } catch (err) {
        if (err && err.persist) {
          draft.rev += 1;
          await client.query(`UPDATE ${TABLE} SET doc = $2::jsonb, updated_at = now() WHERE id = $1`,
            [ROW_ID, JSON.stringify(draft)]);
          await client.query('COMMIT');
        } else {
          await client.query('ROLLBACK');
        }
        finished = true;
        throw err;
      }
      draft.rev += 1;
      await client.query(`UPDATE ${TABLE} SET doc = $2::jsonb, updated_at = now() WHERE id = $1`,
        [ROW_ID, JSON.stringify(draft)]);
      await client.query('COMMIT');
      finished = true;
      return result;
    } catch (err) {
      if (!finished) {
        try { await client.query('ROLLBACK'); } catch { /* already closed */ }
      }
      throw err;
    } finally {
      if (!this.injectedClient && client.release) client.release();
    }
  }
}

function createStoreFromEnv(env = process.env) {
  if (env.DATABASE_URL) return new PostgresStore({ connectionString: env.DATABASE_URL });
  const file = env.DATA_FILE || path.join(process.cwd(), 'data.json');
  return new FileStore(file);
}

module.exports = { emptyState, normalizeState, MemoryStore, FileStore, PostgresStore, createStoreFromEnv };
