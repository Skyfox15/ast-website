const http = require('http');
const fs = require('fs');
const path = require('path');
const { getDiscordStatuses, startDiscordStatusTracking } = require('./discord-status');
const wichtelnPromise = import('../wichteln/index.js');

const PORT = Number(process.env.PORT) || 3000;
const sitePath = path.join(__dirname, '..', 'minecraft-site');
const mimeTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function sendFile(response, filePath) {
  fs.readFile(filePath, (error, data) => {
    if (error) {
      response.writeHead(error.code === 'ENOENT' ? 404 : 500, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end(error.code === 'ENOENT' ? 'Nicht gefunden.' : 'Serverfehler.');
      return;
    }
    response.writeHead(200, {
      'Content-Type': mimeTypes[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff'
    });
    response.end(data);
  });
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
  if (pathname === '/status') {
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify(getDiscordStatuses()));
    return;
  }

  const requestedPath = pathname === '/' ? 'index.html' : pathname.slice(1);
  const safePath = path.normalize(requestedPath).replace(/^([.][.][\\/])+/, '');
  const filePath = path.join(sitePath, safePath);
  if (!filePath.startsWith(sitePath)) {
    response.writeHead(403);
    response.end('Zugriff verweigert.');
    return;
  }

  sendFile(response, filePath);
});

server.listen(PORT, () => console.log(`AST Website läuft auf Port ${PORT}`));
startDiscordStatusTracking().catch((error) => console.error('[discord] Status-Tracking:', error.message));
