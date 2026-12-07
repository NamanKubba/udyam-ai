// Minimal auth: scrypt password hashes + HMAC-signed bearer tokens (no extra deps).
import crypto from 'node:crypto';
import { db, sharedMap } from './store.js';

const SECRET = process.env.AUTH_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.AUTH_SECRET) console.warn('AUTH_SECRET not set — using a random secret; sessions reset on restart.');
const CUSTOMER_TTL_MS = 7 * 24 * 3600 * 1000;
const ADMIN_TTL_MS = 30 * 60 * 1000;
const localAdminSessions = new Map();
const adminSessions = (forWrite) => sharedMap('adminSessions', localAdminSessions, forWrite);

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${crypto.scryptSync(String(pw), salt, 64).toString('hex')}`;
}
export function checkPassword(pw, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const a = crypto.scryptSync(String(pw), salt, 64), b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const b64 = (s) => Buffer.from(s).toString('base64url');
const sig = (p) => crypto.createHmac('sha256', SECRET).update(p).digest('base64url');
export function signToken(user) {
  const now = Date.now();
  const claims = { sub: user.id, role: user.role, exp: now + CUSTOMER_TTL_MS };
  if (user.role === 'admin') {
    const sessions = adminSessions(true);
    for (const [id, session] of sessions) {
      if (session.expiresAt <= now) sessions.delete(id);
    }
    claims.exp = now + ADMIN_TTL_MS;
    claims.sid = crypto.randomUUID();
    sessions.set(claims.sid, { userId: user.id, expiresAt: claims.exp });
  }
  const p = b64(JSON.stringify(claims));
  return `${p}.${sig(p)}`;
}
function readToken(t) {
  const [p, s, extra] = String(t || '').split('.');
  if (!p || !s || extra !== undefined) return null;
  const actual = Buffer.from(s);
  const expected = Buffer.from(sig(p));
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;
  try { const c = JSON.parse(Buffer.from(p, 'base64url').toString()); return c.exp > Date.now() ? c : null; } catch { return null; }
}

export const publicUser = (u) => u && { id: u.id, role: u.role, name: u.name, phone: u.phone, username: u.username };

// Attaches req.user when a valid token is present (never rejects).
export function authenticate(req, _res, next) {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
  const claims = m && readToken(m[1]);
  const user = claims && db.user(claims.sub);
  req.user = null;
  if (user?.role !== claims?.role || !user) return next();
  if (user.role === 'admin') {
    const session = adminSessions(false).get(claims.sid);
    if (session?.userId !== user.id || session.expiresAt <= Date.now()) return next();
    req.adminSessionId = claims.sid;
  }
  req.user = user;
  next();
}

export function revokeAdminSession(req) {
  if (req.adminSessionId) adminSessions(true).delete(req.adminSessionId);
}
export const requireUser = (req, res, next) => (req.user ? next() : res.status(401).json({ error: 'Please log in' }));
export const requireAdmin = (req, res, next) => (req.user?.role === 'admin' ? next() : res.status(req.user ? 403 : 401).json({ error: 'Admin login required' }));

// Seed an admin account from env (defaults are for local demo only).
export function seedAdmin() {
  const username = process.env.ADMIN_USER || 'admin';
  if (db.userBy((u) => u.role === 'admin' && u.username === username)) return;
  const pw = process.env.ADMIN_PASSWORD || 'admin123';
  if (!process.env.ADMIN_PASSWORD) console.warn(`ADMIN_PASSWORD not set — seeded demo admin "${username}" / "admin123". Change it before deploying.`);
  db.addUser({ role: 'admin', username, name: 'Back office admin', password: hashPassword(pw) });
}
