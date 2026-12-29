const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { getDiscordStatuses, startDiscordStatusTracking } = require('./discord-status');
const wichtelnPromise = import('../wichteln/index.js');

const PORT = Number(process.env.PORT) || 3000;
const MC_HOST = process.env.MC_HOST || 'astakrobaten.cc';
const sitePath = path.join(__dirname, '..', 'minecraft-site');
const notFoundPath = path.join(sitePath, '404.html');

const mimeTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.zip': 'application/zip'
};

const compressibleExts = new Set(['.html', '.css', '.js', '.json', '.svg']);
const longCacheExts = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg', '.ico', '.woff2']);

/* ---------- Discord Online-/Mitgliederzahlen (5 Min. Server-Cache, DSGVO-freundlich) ---------- */
let dcCache = { ts: 0, data: { online: 0, total: 0 } };
let dcInFlight = null;

function fetchDiscordCounts() {
  const now = Date.now();
  if (now - dcCache.ts < 300000 && dcCache.ts > 0) {
    return Promise.resolve(dcCache.data);
  }
  if (dcInFlight) return dcInFlight;

  dcInFlight = new Promise((resolve) => {
    const req = https.get(
      'https://discord.com/api/v9/invites/kXQ8Tdaytt?with_counts=true',
      { headers: { 'User-Agent': 'Astakrobaten-Website/1.0' }, timeout: 5000 },
      (res) => {
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          try {
            const raw = JSON.parse(body);
            if (raw && typeof raw.approximate_presence_count === 'number') {
              const data = {
                online: Number(raw.approximate_presence_count) || 0,
                total: Number(raw.approximate_member_count) || 0
              };
              dcCache = { ts: Date.now(), data };
              resolve(data);
              return;
            }
          } catch (_) {}
          resolve(dcCache.data);
        });
      }
    );
    req.on('timeout', () => { req.destroy(); resolve(dcCache.data); });
    req.on('error', () => resolve(dcCache.data));
  }).finally(() => { dcInFlight = null; });

  return dcInFlight;
}

/* ---------- Minecraft Live-Status (45s Cache) ---------- */
let mcCache = { ts: 0, data: { online: false, host: MC_HOST, players: { online: 0, max: 0 }, version: '' } };
let mcInFlight = null;

function fetchMcStatus() {
  const now = Date.now();
  if (now - mcCache.ts < 45000 && mcCache.ts > 0) {
    return Promise.resolve(mcCache.data);
  }
  if (mcInFlight) return mcInFlight;

  mcInFlight = new Promise((resolve) => {
    const req = https.get(
      `https://api.mcsrvstat.us/3/${encodeURIComponent(MC_HOST)}`,
      { headers: { 'User-Agent': 'Astakrobaten-Website/1.0' }, timeout: 5000 },
      (res) => {
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          try {
            const raw = JSON.parse(body);
            const data = {
              online: Boolean(raw && raw.online),
              host: MC_HOST,
              players: {
                online: Number(raw?.players?.online) || 0,
                max: Number(raw?.players?.max) || 0
              },
              version: typeof raw?.version === 'string' ? raw.version : ''
            };
            mcCache = { ts: Date.now(), data };
            resolve(data);
          } catch (_) {
            resolve(mcCache.data);
          }
        });
      }
    );
    req.on('timeout', () => { req.destroy(); resolve(mcCache.data); });
    req.on('error', () => resolve(mcCache.data));
  }).finally(() => { mcInFlight = null; });

  return mcInFlight;
}

/* ---------- 404 Helper ---------- */
function sendNotFound(request, response) {
  fs.readFile(notFoundPath, 'utf8', (err, html) => {
    if (err) {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('404 - Seite nicht gefunden.');
      return;
    }
    const rendered = html.replace('<head>', '<head>\n  <base href="/">');
    response.writeHead(404, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN',
      'Referrer-Policy': 'no-referrer'
    });
    if (request.method === 'HEAD') {
      response.end();
      return;
    }
    response.end(rendered);
  });
}

/* ---------- Static File Streaming + Range + ETag + Cache + Gzip ---------- */
function sendFile(request, response, filePath) {
  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      sendNotFound(request, response);
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = mimeTypes[ext] || 'application/octet-stream';
    const etag = `W/"${stats.size}-${Math.floor(stats.mtimeMs)}"`;

    const headers = {
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      'ETag': etag,
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN',
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
    };

    if (longCacheExts.has(ext)) {
      headers['Cache-Control'] = 'public, max-age=604800, immutable';
    } else if (ext === '.css' || ext === '.js') {
      headers['Cache-Control'] = 'public, max-age=3600';
    } else if (ext === '.zip') {
      headers['Cache-Control'] = 'public, max-age=86400';
      headers['Content-Disposition'] = `attachment; filename="${path.basename(filePath)}"`;
    } else {
      headers['Cache-Control'] = 'no-cache';
    }

    const range = request.headers.range;
    if (!range && request.headers['if-none-match'] === etag) {
      response.writeHead(304, headers);
      response.end();
      return;
    }

    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match) {
        response.writeHead(416, { 'Content-Range': `bytes */${stats.size}` });
        response.end();
        return;
      }
      const start = match[1] ? parseInt(match[1], 10) : 0;
      const end = match[2] ? parseInt(match[2], 10) : stats.size - 1;
      if (start >= stats.size || end >= stats.size || start > end) {
        response.writeHead(416, { 'Content-Range': `bytes */${stats.size}` });
        response.end();
        return;
      }
      headers['Content-Range'] = `bytes ${start}-${end}/${stats.size}`;
      headers['Content-Length'] = end - start + 1;
      response.writeHead(206, headers);
      if (request.method === 'HEAD') {
        response.end();
        return;
      }
      fs.createReadStream(filePath, { start, end }).pipe(response);
      return;
    }

    const acceptEnc = String(request.headers['accept-encoding'] || '');
    if (compressibleExts.has(ext) && stats.size > 1024 && /\bgzip\b/i.test(acceptEnc)) {
      headers['Content-Encoding'] = 'gzip';
      headers['Vary'] = 'Accept-Encoding';
      response.writeHead(200, headers);
      if (request.method === 'HEAD') {
        response.end();
        return;
      }
      fs.createReadStream(filePath).pipe(zlib.createGzip({ level: 6 })).pipe(response);
      return;
    }

    headers['Content-Length'] = stats.size;
    response.writeHead(200, headers);
    if (request.method === 'HEAD') {
      response.end();
      return;
    }
    fs.createReadStream(filePath).pipe(response);
  });
}

function resolveSiteFile(pathname) {
  if (pathname === '/' || pathname === '') return path.join(sitePath, 'index.html');
  if (pathname === '/wiki' || pathname === '/astattack' || pathname === '/astattack/') {
    return path.join(sitePath, 'astattack', 'astattack.html');
  }
  const clean = path.normalize(pathname.slice(1)).replace(/^([.][.][\\/])+/, '');
  const candidate = path.join(sitePath, clean);
  if (!candidate.startsWith(sitePath)) return null;

  if (fs.existsSync(candidate)) {
    const st = fs.statSync(candidate);
    if (st.isFile()) return candidate;
    if (st.isDirectory()) {
      const idx = path.join(candidate, 'index.html');
      if (fs.existsSync(idx)) return idx;
    }
  }
  if (!path.extname(candidate) && fs.existsSync(candidate + '.html')) {
    return candidate + '.html';
  }
  return candidate;
}

const server = http.createServer((request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, `http://${request.headers.host || 'localhost'}`).pathname);

  if (pathname === '/wichteln' || pathname.startsWith('/wichteln/')) {
    wichtelnPromise
      .then(({ wichtelnHandler }) => wichtelnHandler(request, response))
      .catch((error) => {
        console.error('[wichteln]', error);
        if (!response.headersSent) {
          response.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
          response.end(JSON.stringify({ error: 'Serverfehler.' }));
        }
      });
    return;
  }

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' });
    response.end();
    return;
  }

  if (pathname === '/index.html') {
    response.writeHead(301, { Location: '/' });
    response.end();
    return;
  }

  if (pathname === '/status') {
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify(getDiscordStatuses()));
    return;
  }

  if (pathname === '/api/discord-counts') {
    fetchDiscordCounts().then((data) => {
      response.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=120',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer'
      });
      response.end(JSON.stringify(data));
    });
    return;
  }

  if (pathname === '/api/mc-status') {
    fetchMcStatus().then((data) => {
      response.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=30',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer'
      });
      response.end(JSON.stringify(data));
    });
    return;
  }

  const filePath = resolveSiteFile(pathname);
  if (!filePath) {
    response.writeHead(403);
    response.end('Zugriff verweigert.');
    return;
  }

  sendFile(request, response, filePath);
});

server.listen(PORT, () => console.log(`AST Website läuft auf Port ${PORT}`));
startDiscordStatusTracking().catch((error) => console.error('[discord] Status-Tracking:', error.message));
