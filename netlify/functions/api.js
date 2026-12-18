'use strict';
/**
 * Netlify Function adapter. netlify.toml rewrites /api/* to this function,
 * so the public API paths are exactly the ones in the README.
 * Requires DATABASE_URL (Neon Postgres) in the Netlify environment —
 * the function filesystem is ephemeral and must not hold the data file.
 */
const { createApp } = require('../../lib/app');

let app;
function getApp() {
  if (!app) app = createApp();
  return app;
}

exports.handler = async (event) => {
  let path = event.path || '/api/health';
  // When invoked directly (/.netlify/functions/api/...) normalize to /api/...
  path = path.replace(/^\/\.netlify\/functions\/api(?=\/|$)/, '/api');
  if (path === '/api') path = '/api/health';
  const headers = {};
  for (const [k, v] of Object.entries(event.headers || {})) headers[k.toLowerCase()] = v;
  const body = event.isBase64Encoded
    ? Buffer.from(event.body || '', 'base64').toString('utf8')
    : (event.body || '');
  const ip = (headers['x-forwarded-for'] || headers['x-nf-client-connection-ip'] || '')
    .split(',')[0].trim() || 'unknown';
  const result = await getApp().handle({
    method: event.httpMethod,
    path,
    query: event.queryStringParameters || {},
    headers,
    body,
    ip,
  });
  return {
    statusCode: result.status,
    headers: result.headers,
    body: JSON.stringify(result.body),
  };
};
