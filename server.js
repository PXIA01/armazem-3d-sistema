'use strict';
/**
 * Local server: JSON API under /api/* + static files from public/ (when the
 * frontend folder exists). In production the same API runs as a Netlify
 * Function (netlify/functions/api.js) and Netlify serves the statics.
 *
 *   npm start            # PORT (default 3000), DATA_FILE or DATABASE_URL
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('./lib/app');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.webp': 'image/webp', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8', '.map': 'application/json; charset=utf-8',
};
const MAX_BODY = 1024 * 1024;

function createServer(options = {}) {
  const app = options.app || createApp(options);
  const publicDir = path.resolve(options.publicDir || path.join(__dirname, 'public'));

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > MAX_BODY) {
            res.writeHead(413, { 'content-type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ error: 'Corpo da requisição muito grande', code: 'too_large' }));
          }
          chunks.push(chunk);
        }
        const result = await app.handle({
          method: req.method,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
          headers: req.headers,
          body: Buffer.concat(chunks).toString('utf8'),
          ip: (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress,
        });
        res.writeHead(result.status, result.headers);
        return res.end(JSON.stringify(result.body));
      }

      // Static files from public/ (SPA fallback to index.html).
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'content-type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'Método não permitido', code: 'method_not_allowed' }));
      }
      const safe = path.normalize(path.join(publicDir, decodeURIComponent(url.pathname)));
      if (!safe.startsWith(publicDir)) {
        res.writeHead(403); return res.end('Forbidden');
      }
      let file = safe;
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        file = path.join(publicDir, 'index.html');
      }
      if (!fs.existsSync(file)) {
        res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({
          error: 'Frontend (public/) ainda não publicado. A API está em /api/health.',
          code: 'not_found',
        }));
      }
      res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
      if (req.method === 'HEAD') return res.end();
      return fs.createReadStream(file).pipe(res);
    } catch (err) {
      console.error('[armazem-3d] erro no servidor:', err);
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'Erro interno do servidor', code: 'internal' }));
    }
  });
  return { server, app };
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  const { server, app } = createServer();
  server.listen(port, () => {
    console.log(`Armazém 3D Sistema em http://localhost:${port} (storage: ${app.store.kind})`);
    console.log(`Health: http://localhost:${port}/api/health`);
  });
}

module.exports = { createServer };
