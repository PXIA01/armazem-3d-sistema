'use strict';
const { createApp } = require('../lib/app');
const { MemoryStore } = require('../lib/store');

// In-memory app with a controllable clock and tiny cookie-jar clients.
// client.fork() = another browser/user on the same app and clock.
function makeClient(options = {}) {
  const clockRef = { t: options.startAt ? new Date(options.startAt).getTime() : Date.now() };
  const app = createApp({
    store: options.store || new MemoryStore(),
    now: () => new Date(clockRef.t),
    env: {},
    secureCookie: false,
    ...(options.appOptions || {}),
  });

  function jar() {
    let cookie = '';
    async function call(method, path, body, extraHeaders = {}) {
      const headers = { host: 'localhost', ...extraHeaders };
      if (body !== undefined && headers['content-type'] === undefined) headers['content-type'] = 'application/json';
      if (cookie && headers.cookie === undefined) headers.cookie = cookie;
      const res = await app.handle({ method, path, headers, body, ip: options.ip || '127.0.0.1' });
      const setCookie = res.headers['set-cookie'];
      if (setCookie) {
        const pair = setCookie.split(';')[0];
        cookie = pair.endsWith('=') ? '' : pair;
      }
      return res;
    }
    return {
      app,
      call,
      fork: () => jar(),
      get: (path, h) => call('GET', path, undefined, h),
      post: (path, body, h) => call('POST', path, body === undefined ? {} : body, h),
      patch: (path, body, h) => call('PATCH', path, body, h),
      del: (path, h) => call('DELETE', path, {}, h),
      advanceSeconds: (s) => { clockRef.t += s * 1000; },
      getCookie: () => cookie,
      setCookie: (c) => { cookie = c; },
    };
  }
  return jar();
}

async function registerCompany(client, overrides = {}) {
  const res = await client.post('/api/auth/register', {
    companyName: 'Armazém Teste LTDA',
    name: 'Gestora Teste',
    email: 'gestora@teste.com',
    password: 'senha-forte-1',
    ...overrides,
  });
  if (res.status !== 201) throw new Error(`register falhou: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

async function inviteAndRegister(gestorClient, { role = 'operador', email = 'op@teste.com', name = 'Operador Teste' } = {}) {
  const inv = await gestorClient.post('/api/invites', { role, email });
  if (inv.status !== 201) throw new Error(`invite falhou: ${JSON.stringify(inv.body)}`);
  const client = gestorClient.fork();
  const res = await client.post('/api/auth/register-invite', {
    code: inv.body.code, name, email, password: 'senha-forte-2',
  });
  if (res.status !== 201) throw new Error(`register-invite falhou: ${JSON.stringify(res.body)}`);
  return { client, user: res.body.user, invite: inv.body, recoveryCodes: res.body.recoveryCodes };
}

module.exports = { makeClient, registerCompany, inviteAndRegister };
