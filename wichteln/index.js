import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.SERVER_PORT || process.env.PORT || 3001);
const HOST = process.env.HOST || '0.0.0.0';
const BASE_PATH = (process.env.BASE_PATH || '/wichteln').replace(/\/+$/, '');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'wichteln.json');
const HTML_FILE = path.join(__dirname, 'index.html');
const COOKIE_NAME = 'wichteln_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------------------------------------------------------------------------
// Persistent JSON Store (atomic writes, zero dependencies, works on any Node 22)
// ---------------------------------------------------------------------------
const defaultDb = () => ({
  nextUserId: 1,
  settings: {
    title: 'Wichtelrunde',
    budgetMin: 15,
    budgetMax: 20,
    shippingNote:
      'Bitte versende dein Geschenk rechtzeitig per Post, prüfe die Empfängeradresse sorgfältig und halte den Absender nach Möglichkeit anonym.',
    handoverDate: '24. Dezember 2026',
    isDrawn: false,
    drawnAt: null,
  },
  users: [],
  sessions: {},
  assignments: {}, // { [giverId]: receiverId } — strictly private
});

function loadDb() {
  if (!fs.existsSync(DB_FILE)) {
    const initial = defaultDb();
    saveDb(initial);
    return initial;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    return {
      ...defaultDb(),
      ...parsed,
      settings: { ...defaultDb().settings, ...(parsed.settings || {}) },
      users: Array.isArray(parsed.users) ? parsed.users : [],
      sessions: parsed.sessions && typeof parsed.sessions === 'object' ? parsed.sessions : {},
      assignments:
        parsed.assignments && typeof parsed.assignments === 'object' ? parsed.assignments : {},
    };
  } catch {
    const fallback = defaultDb();
    saveDb(fallback);
    return fallback;
  }
}

function saveDb(state) {
  const tmpFile = `${DB_FILE}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmpFile, DB_FILE);
}

const db = loadDb();

// ---------------------------------------------------------------------------
// Helpers: Crypto, Validation, Cookies, Derangement
// ---------------------------------------------------------------------------
const cleanStr = (val, max = 200) =>
  typeof val === 'string' ? val.trim().replace(/\s+/g, ' ').slice(0, max) : '';

const cleanMultiline = (val, max = 500) =>
  typeof val === 'string' ? val.trim().slice(0, max) : '';

const normalizeName = (name) => cleanStr(name, 80).toLowerCase();

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, stored) {
  if (!stored || typeof stored !== 'string') return false;
  const [salt, keyHex] = stored.split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function generateClaimCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i++) out += alphabet[bytes[i] % alphabet.length];
  return `${out.slice(0, 4)}-${out.slice(4, 8)}`;
}

function createClosedLoopDerangement(ids) {
  const unique = Array.from(new Set(ids));
  if (unique.length < 3) {
    throw new Error('Für die Auslosung werden mindestens 3 Teilnehmer benötigt.');
  }
  const shuffled = [...unique];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const map = {};
  for (let i = 0; i < shuffled.length; i++) {
    const giver = shuffled[i];
    const receiver = shuffled[(i + 1) % shuffled.length];
    if (giver === receiver) throw new Error('Ungültige Auslosung erkannt.');
    map[String(giver)] = receiver;
  }
  return map;
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const result = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) result[key] = decodeURIComponent(val);
  }
  return result;
}

function isSecureRequest(req) {
  if (process.env.COOKIE_SECURE === 'false') return false;
  if (process.env.COOKIE_SECURE === 'true') return true;
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string' && proto.split(',')[0].trim() === 'https') return true;
  return process.env.NODE_ENV === 'production';
}

function buildSessionCookie(req, token, clear = false) {
  const parts = [
    `${COOKIE_NAME}=${clear ? '' : encodeURIComponent(token)}`,
    `Path=${BASE_PATH || '/'}`,
    'HttpOnly',
    'SameSite=Lax',
    clear ? 'Max-Age=0' : `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (isSecureRequest(req)) parts.push('Secure');
  return parts.join('; ');
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.sessions[token] = {
    userId,
    expiresAt: Date.now() + SESSION_TTL_MS,
  };
  saveDb(db);
  return token;
}

function getAuthedUser(req) {
  const cookies = parseCookies(req);
  const token = cookies[COOKIE_NAME];
  if (!token) return null;
  const session = db.sessions[token];
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    delete db.sessions[token];
    saveDb(db);
    return null;
  }
  const user = db.users.find((u) => u.id === session.userId);
  if (!user) return null;
  return { user, token };
}

function toPublicUser(u) {
  return {
    id: u.id,
    name: u.name,
    role: u.role,
    street: u.street,
    houseNumber: u.houseNumber,
    postalCode: u.postalCode,
    city: u.city,
    wishlist: u.wishlist,
    createdAt: u.createdAt,
  };
}

function toAdminParticipant(u) {
  return {
    ...toPublicUser(u),
    hasPassword: Boolean(u.passwordHash),
    claimCode: u.claimCode || null,
  };
}

function validateAddress(body) {
  const street = cleanStr(body.street, 120);
  const houseNumber = cleanStr(body.houseNumber, 20);
  const postalCode = cleanStr(body.postalCode, 12);
  const city = cleanStr(body.city, 80);
  if (street.length < 2) return { error: 'Bitte gib deine Straße an.' };
  if (houseNumber.length < 1) return { error: 'Bitte gib deine Hausnummer an.' };
  if (postalCode.length < 3) return { error: 'Bitte gib eine gültige PLZ an.' };
  if (city.length < 2) return { error: 'Bitte gib deine Stadt an.' };
  return { street, houseNumber, postalCode, city };
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 65536) throw new Error('PAYLOAD_TOO_LARGE');
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Error('INVALID_JSON');
  }
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="none">
  <rect width="32" height="32" rx="8" fill="#121214" stroke="#27272A" />
  <rect x="8.5" y="13.5" width="15" height="10" rx="1.5" stroke="#F4F4F5" stroke-width="1.6" />
  <path d="M7.5 13.5H24.5V10.5C24.5 9.95 24.05 9.5 23.5 9.5H8.5C7.95 9.5 7.5 9.95 7.5 10.5V13.5Z" stroke="#F4F4F5" stroke-width="1.6" />
  <path d="M16 9.5V23.5" stroke="#F4F4F5" stroke-width="1.6" />
  <path d="M16 9.5C14.5 7.2 12 7 11.5 8.5C11.1 9.7 13.5 9.5 16 9.5Z" stroke="#F4F4F5" stroke-width="1.4" stroke-linejoin="round" />
  <path d="M16 9.5C17.5 7.2 20 7 20.5 8.5C20.9 9.7 18.5 9.5 16 9.5Z" stroke="#F4F4F5" stroke-width="1.4" stroke-linejoin="round" />
</svg>`;

// ---------------------------------------------------------------------------
// API Router (mounted strictly under BASE_PATH + '/api')
// ---------------------------------------------------------------------------
async function handleApi(req, res, apiPath) {
  const method = req.method || 'GET';

  // Public status
  if (method === 'GET' && apiPath === '/auth/status') {
    return sendJson(res, 200, {
      hasOwner: db.users.length > 0,
      isDrawn: db.settings.isDrawn,
      title: db.settings.title,
      budgetMin: db.settings.budgetMin,
      budgetMax: db.settings.budgetMax,
      handoverDate: db.settings.handoverDate,
    });
  }

  // Register
  if (method === 'POST' && apiPath === '/auth/register') {
    if (db.settings.isDrawn) {
      return sendJson(res, 409, {
        error: 'Die Auslosung wurde bereits durchgeführt. Neue Registrierungen sind nicht mehr möglich.',
      });
    }
    const body = await readJsonBody(req);
    const name = cleanStr(body.name, 80);
    const password = typeof body.password === 'string' ? body.password : '';
    if (name.length < 2) return sendJson(res, 400, { error: 'Bitte gib deinen Namen an (mind. 2 Zeichen).' });
    if (password.length < 6) {
      return sendJson(res, 400, { error: 'Das Passwort muss mindestens 6 Zeichen lang sein.' });
    }
    const addr = validateAddress(body);
    if (addr.error) return sendJson(res, 400, { error: addr.error });

    const norm = normalizeName(name);
    if (db.users.some((u) => u.nameNormalized === norm)) {
      return sendJson(res, 409, {
        error: 'Dieser Name ist bereits vergeben. Bitte melde dich an oder wähle einen anderen Namen.',
      });
    }

    const user = {
      id: db.nextUserId++,
      name,
      nameNormalized: norm,
      passwordHash: hashPassword(password),
      claimCode: null,
      role: db.users.length === 0 ? 'owner' : 'member',
      street: addr.street,
      houseNumber: addr.houseNumber,
      postalCode: addr.postalCode,
      city: addr.city,
      wishlist: cleanMultiline(body.wishlist, 500),
      createdAt: new Date().toISOString(),
    };
    db.users.push(user);
    const token = createSession(user.id);
    return sendJson(res, 201, { user: toPublicUser(user) }, { 'Set-Cookie': buildSessionCookie(req, token) });
  }

  // Login
  if (method === 'POST' && apiPath === '/auth/login') {
    const body = await readJsonBody(req);
    const norm = normalizeName(body.name || '');
    const password = typeof body.password === 'string' ? body.password : '';
    if (!norm || !password) {
      return sendJson(res, 400, { error: 'Bitte gib deinen Namen und dein Passwort ein.' });
    }
    const user = db.users.find((u) => u.nameNormalized === norm);
    if (!user) return sendJson(res, 401, { error: 'Name oder Passwort ist nicht korrekt.' });
    if (!user.passwordHash) {
      return sendJson(res, 403, {
        error: 'Für dieses Konto wurde noch kein Passwort gesetzt. Bitte löse zuerst deinen Einladungscode ein.',
      });
    }
    if (!verifyPassword(password, user.passwordHash)) {
      return sendJson(res, 401, { error: 'Name oder Passwort ist nicht korrekt.' });
    }
    const token = createSession(user.id);
    return sendJson(res, 200, { user: toPublicUser(user) }, { 'Set-Cookie': buildSessionCookie(req, token) });
  }

  // Claim account via invite code
  if (method === 'POST' && apiPath === '/auth/claim') {
    const body = await readJsonBody(req);
    const code = cleanStr(body.claimCode, 20).toUpperCase();
    const password = typeof body.password === 'string' ? body.password : '';
    if (code.length < 4) return sendJson(res, 400, { error: 'Bitte gib deinen Einladungscode an.' });
    if (password.length < 6) {
      return sendJson(res, 400, { error: 'Das neue Passwort muss mindestens 6 Zeichen lang sein.' });
    }
    const user = db.users.find((u) => u.claimCode && u.claimCode.toUpperCase() === code);
    if (!user) {
      return sendJson(res, 404, { error: 'Einladungscode wurde nicht gefunden oder bereits verwendet.' });
    }
    user.passwordHash = hashPassword(password);
    user.claimCode = null;
    const token = createSession(user.id);
    return sendJson(res, 200, { user: toPublicUser(user) }, { 'Set-Cookie': buildSessionCookie(req, token) });
  }

  // Authenticated routes below
  const auth = getAuthedUser(req);
  if (!auth) {
    return sendJson(
      res,
      401,
      { error: 'Nicht angemeldet.' },
      { 'Set-Cookie': buildSessionCookie(req, '', true) }
    );
  }
  const { user: currentUser, token: currentToken } = auth;

  if (method === 'POST' && apiPath === '/auth/logout') {
    delete db.sessions[currentToken];
    saveDb(db);
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': buildSessionCookie(req, '', true) });
  }

  if (method === 'GET' && apiPath === '/auth/me') {
    return sendJson(res, 200, { user: toPublicUser(currentUser) });
  }

  // Dashboard (names only in pool; ONLY own assigned partner)
  if (method === 'GET' && apiPath === '/dashboard') {
    const participants = db.users.map((u) => ({
      id: u.id,
      name: u.name,
      role: u.role,
      isCurrentUser: u.id === currentUser.id,
    }));

    let assignment = null;
    if (db.settings.isDrawn) {
      const receiverId = db.assignments[String(currentUser.id)];
      const partner = db.users.find((u) => u.id === receiverId);
      if (partner) {
        assignment = {
          name: partner.name,
          street: partner.street,
          houseNumber: partner.houseNumber,
          postalCode: partner.postalCode,
          city: partner.city,
          wishlist: partner.wishlist,
        };
      }
    }

    return sendJson(res, 200, {
      user: toPublicUser(currentUser),
      settings: db.settings,
      participants,
      assignment,
    });
  }

  // Update own profile
  if (method === 'PATCH' && apiPath === '/profile') {
    const body = await readJsonBody(req);
    const addr = validateAddress(body);
    if (addr.error) return sendJson(res, 400, { error: addr.error });

    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    if (newPassword && newPassword.length < 6) {
      return sendJson(res, 400, { error: 'Das neue Passwort muss mindestens 6 Zeichen lang sein.' });
    }

    currentUser.street = addr.street;
    currentUser.houseNumber = addr.houseNumber;
    currentUser.postalCode = addr.postalCode;
    currentUser.city = addr.city;
    currentUser.wishlist = cleanMultiline(body.wishlist, 500);
    if (newPassword) currentUser.passwordHash = hashPassword(newPassword);
    saveDb(db);
    return sendJson(res, 200, { user: toPublicUser(currentUser) });
  }

  // Admin routes (Owner only — NEVER expose assignments!)
  if (apiPath.startsWith('/admin/')) {
    if (currentUser.role !== 'owner') {
      return sendJson(res, 403, { error: 'Nur der Organisator hat Zugriff auf diesen Bereich.' });
    }

    if (method === 'GET' && apiPath === '/admin/participants') {
      return sendJson(res, 200, {
        participants: db.users.map(toAdminParticipant),
        settings: db.settings,
      });
    }

    if (method === 'POST' && apiPath === '/admin/participants') {
      if (db.settings.isDrawn) {
        return sendJson(res, 409, {
          error: 'Die Auslosung ist bereits abgeschlossen. Es können keine weiteren Teilnehmer hinzugefügt werden.',
        });
      }
      const body = await readJsonBody(req);
      const name = cleanStr(body.name, 80);
      if (name.length < 2) return sendJson(res, 400, { error: 'Name muss mindestens 2 Zeichen lang sein.' });
      const addr = validateAddress(body);
      if (addr.error) return sendJson(res, 400, { error: addr.error });

      const initialPassword = typeof body.initialPassword === 'string' ? body.initialPassword : '';
      if (initialPassword && initialPassword.length < 6) {
        return sendJson(res, 400, { error: 'Das Initial-Passwort muss mindestens 6 Zeichen lang sein.' });
      }

      const norm = normalizeName(name);
      if (db.users.some((u) => u.nameNormalized === norm)) {
        return sendJson(res, 409, { error: 'Ein Teilnehmer mit diesem Namen existiert bereits.' });
      }

      const participant = {
        id: db.nextUserId++,
        name,
        nameNormalized: norm,
        passwordHash: initialPassword ? hashPassword(initialPassword) : null,
        claimCode: initialPassword ? null : generateClaimCode(),
        role: 'member',
        street: addr.street,
        houseNumber: addr.houseNumber,
        postalCode: addr.postalCode,
        city: addr.city,
        wishlist: cleanMultiline(body.wishlist, 500),
        createdAt: new Date().toISOString(),
      };
      db.users.push(participant);
      saveDb(db);
      return sendJson(res, 201, { participant: toAdminParticipant(participant) });
    }

    const participantMatch = apiPath.match(/^\/admin\/participants\/(\d+)$/);
    if (participantMatch) {
      const targetId = Number(participantMatch[1]);
      const target = db.users.find((u) => u.id === targetId);
      if (!target) return sendJson(res, 404, { error: 'Teilnehmer nicht gefunden.' });

      if (method === 'PATCH') {
        const body = await readJsonBody(req);
        const name = cleanStr(body.name, 80);
        if (name.length < 2) return sendJson(res, 400, { error: 'Name muss mindestens 2 Zeichen lang sein.' });
        const addr = validateAddress(body);
        if (addr.error) return sendJson(res, 400, { error: addr.error });

        const norm = normalizeName(name);
        if (db.users.some((u) => u.nameNormalized === norm && u.id !== targetId)) {
          return sendJson(res, 409, { error: 'Ein anderer Teilnehmer nutzt diesen Namen bereits.' });
        }

        const resetPassword = typeof body.resetPassword === 'string' ? body.resetPassword : '';
        if (resetPassword && resetPassword.length < 6) {
          return sendJson(res, 400, { error: 'Das neue Passwort muss mindestens 6 Zeichen lang sein.' });
        }

        target.name = name;
        target.nameNormalized = norm;
        target.street = addr.street;
        target.houseNumber = addr.houseNumber;
        target.postalCode = addr.postalCode;
        target.city = addr.city;
        target.wishlist = cleanMultiline(body.wishlist, 500);

        if (resetPassword) {
          target.passwordHash = hashPassword(resetPassword);
          target.claimCode = null;
        } else if (body.regenerateClaimCode === true && target.id !== currentUser.id) {
          target.passwordHash = null;
          target.claimCode = generateClaimCode();
        }

        saveDb(db);
        return sendJson(res, 200, { participant: toAdminParticipant(target) });
      }

      if (method === 'DELETE') {
        if (targetId === currentUser.id) {
          return sendJson(res, 400, { error: 'Der Organisator kann sich nicht selbst entfernen.' });
        }
        if (db.settings.isDrawn) {
          return sendJson(res, 409, {
            error: 'Nach abgeschlossener Auslosung können keine Teilnehmer mehr entfernt werden.',
          });
        }
        db.users = db.users.filter((u) => u.id !== targetId);
        for (const [tok, sess] of Object.entries(db.sessions)) {
          if (sess.userId === targetId) delete db.sessions[tok];
        }
        saveDb(db);
        return sendJson(res, 200, { ok: true });
      }
    }

    if (method === 'POST' && apiPath === '/admin/draw') {
      if (db.settings.isDrawn) {
        return sendJson(res, 409, { error: 'Die Auslosung wurde bereits durchgeführt.' });
      }
      if (db.users.length < 3) {
        return sendJson(res, 400, {
          error: 'Für die Auslosung werden mindestens 3 Teilnehmer im Pool benötigt.',
        });
      }
      db.assignments = createClosedLoopDerangement(db.users.map((u) => u.id));
      db.settings.isDrawn = true;
      db.settings.drawnAt = new Date().toISOString();
      saveDb(db);

      // Strictly return status metadata only — NEVER return pairings
      return sendJson(res, 200, {
        ok: true,
        drawnAt: db.settings.drawnAt,
        participantCount: db.users.length,
      });
    }

    if (method === 'PATCH' && apiPath === '/admin/settings') {
      const body = await readJsonBody(req);
      const title = cleanStr(body.title, 80);
      const handoverDate = cleanStr(body.handoverDate, 80);
      const shippingNote = cleanMultiline(body.shippingNote, 500);
      if (title.length < 2) return sendJson(res, 400, { error: 'Titel darf nicht leer sein.' });
      if (shippingNote.length < 5) {
        return sendJson(res, 400, { error: 'Versandhinweis darf nicht leer sein.' });
      }
      db.settings.title = title;
      db.settings.handoverDate = handoverDate;
      db.settings.shippingNote = shippingNote;
      saveDb(db);
      return sendJson(res, 200, { settings: db.settings });
    }
  }

  return sendJson(res, 404, { error: 'API-Endpunkt nicht gefunden.' });
}

// ---------------------------------------------------------------------------
// Request Handler (funktioniert standalone UND eingebunden in bestehende Node/Express-Apps)
// ---------------------------------------------------------------------------
export async function wichtelnHandler(req, res) {
  try {
    const rawUrl = req.url || '/';
    const url = new URL(rawUrl, `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;
    const origPath = typeof req.originalUrl === 'string'
      ? new URL(req.originalUrl, `http://${req.headers.host || 'localhost'}`).pathname
      : pathname;

    // Redirect bare /wichteln -> /wichteln/
    if (BASE_PATH && origPath === BASE_PATH) {
      res.writeHead(301, { Location: `${BASE_PATH}/` });
      res.end();
      return;
    }

    // Accept both prefixed (/wichteln/api/...) and proxy/Express-stripped (/api/...) paths
    let subPath = pathname;
    if (BASE_PATH && pathname.startsWith(`${BASE_PATH}/`)) {
      subPath = pathname.slice(BASE_PATH.length) || '/';
    }

    // API endpoints under /wichteln/api/...
    if (subPath.startsWith('/api/')) {
      await handleApi(req, res, subPath.slice(4));
      return;
    }

    // Inline SVG favicon under /wichteln/favicon.svg
    if (subPath === '/favicon.svg') {
      res.writeHead(200, {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Cache-Control': 'public, max-age=86400',
      });
      res.end(FAVICON_SVG);
      return;
    }

    // SPA fallback: serve index.html for /, /login, /register, /dashboard, /admin, etc.
    if (req.method === 'GET' || req.method === 'HEAD') {
      const html = fs.readFileSync(HTML_FILE, 'utf8').replaceAll('/wichteln', BASE_PATH);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      res.end(req.method === 'HEAD' ? undefined : html);
      return;
    }

    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
  } catch (err) {
    if (err instanceof Error && err.message === 'INVALID_JSON') {
      return sendJson(res, 400, { error: 'Ungültiges JSON-Format.' });
    }
    if (err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE') {
      return sendJson(res, 413, { error: 'Anfrage ist zu groß.' });
    }
    console.error('[wichteln]', err);
    sendJson(res, 500, { error: 'Ein interner Serverfehler ist aufgetreten.' });
  }
}

export default wichtelnHandler;

// Nur eigenen Server starten, wenn diese Datei direkt via `node index.js` gestartet wird
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const server = http.createServer(wichtelnHandler);
  server.listen(PORT, HOST, () => {
    console.log(`Wichteln läuft auf http://localhost:${PORT}${BASE_PATH}/ (Node ${process.version})`);
  });
}
