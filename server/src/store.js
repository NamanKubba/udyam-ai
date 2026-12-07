// Data store for orders, users, escalations, sessions and the audit log.
//
// - MONGODB_URI set  -> MongoDB is the source of truth. Data is loaded at startup and every change is
//                       written through to MongoDB (collections: orders, users, handoffs, sessions, audit, counters).
// - MONGODB_URI unset -> falls back to the local JSON file (server/data/app-state.json) so the demo runs with no DB.
//
// Reads are served from an in-memory copy so the API stays synchronous and fast; writes are queued in order.
// No KYC documents or raw IDs are ever stored.
import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { finished } from 'node:stream/promises';
import { MongoClient } from 'mongodb';
import { DATA_DIR } from './data.js';

const FILE = path.join(DATA_DIR, 'app-state.json');
const empty = { orders: [], handoffs: [], sessions: [], audit: [], users: [], seq: 1041 };
const AUDIT_MAX = 500, SESSIONS_MAX = 2000;

let state = structuredClone(empty);
let mongo = null; // { client, db }
let queue = Promise.resolve();
const requestStore = new AsyncLocalStorage();
const activeState = () => requestStore.getStore()?.state ?? state;

export function sharedMap(name, local, forWrite = true) {
  const request = requestStore.getStore();
  if (!request) return local;
  if (forWrite) request.changed = true;
  return request.maps[name];
}

export async function withCloudStore(req, res, handle) {
  const documents = mongo.db.collection('udyam_ai_2_cloud');
  const id = 'demo-state';
  const previous = await documents.findOne({ _id: id });
  const now = Date.now();
  const recent = (entries) => new Map((entries || []).filter(([, times]) => times.at(-1) > now - 15 * 60_000));
  const request = {
    state: previous?.state ?? structuredClone(empty),
    changed: false,
    maps: {
      attempts: recent(previous?.maps?.attempts),
      otps: new Map((previous?.maps?.otps || []).filter(([, otp]) => otp.exp > now)),
      chats: new Map(previous?.maps?.chats),
      agentRate: recent(previous?.maps?.agentRate),
      adminSessions: new Map((previous?.maps?.adminSessions || []).filter(([, session]) => session.expiresAt > now)),
    },
  };
  const originalEnd = res.end;
  res.end = function (...args) {
    res.end = originalEnd;
    const finish = async () => {
      if (request.changed) {
        const version = previous?.version ?? 0;
        const record = {
          state: request.state,
          maps: Object.fromEntries(Object.entries(request.maps).map(([name, map]) => [name, Array.from(map)])),
          version: version + 1,
        };
        const result = await documents.updateOne({ _id: id, version }, { $set: record }, { upsert: !previous });
        if (!result.matchedCount && !result.upsertedCount) throw new Error('Deployment state changed while processing the request.');
      }
      originalEnd.apply(res, args);
    };
    finish().catch((error) => {
      console.error('Unable to save deployment state:', error.code ?? error.name);
      if (res.headersSent) { res.destroy(); return; }
      res.removeHeader('content-length');
      res.removeHeader('etag');
      res.statusCode = 503;
      res.setHeader('content-type', 'application/json');
      originalEnd.call(res, JSON.stringify({ error: 'The demo is busy. Please try again.', retryable: true }));
    });
    return res;
  };
  const sent = finished(res, { readable: false, cleanup: true });
  requestStore.run(request, () => handle(req, res));
  await sent;
}

const strip = ({ _id, ...doc }) => doc;
// Serialise writes so they reach MongoDB in the order they happened.
function write(fn) {
  if (!mongo) return;
  queue = queue.then(() => fn(mongo.db)).catch((e) => console.error('MongoDB write failed:', e.message));
}
function persist(coll, doc) {
  const request = requestStore.getStore();
  if (request) { request.changed = true; return; }
  if (mongo) {
    const copy = structuredClone(doc);
    write((d) => d.collection(coll).replaceOne({ id: copy.id }, copy, { upsert: true }));
  } else saveFile();
}
function insert(coll, doc) {
  const request = requestStore.getStore();
  if (request) { request.changed = true; return; }
  if (mongo) { const copy = structuredClone(doc); write((d) => d.collection(coll).insertOne(copy)); } else saveFile();
}
const saveFile = () => fs.writeFileSync(FILE, JSON.stringify(state, null, 2));

export async function initStore() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    if (fs.existsSync(FILE)) state = { ...empty, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
    console.log('Store: JSON file (set MONGODB_URI to use MongoDB)');
    return 'json';
  }
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 });
  await client.connect();
  const d = client.db(process.env.MONGODB_DB || 'udyam_ai');
  mongo = { client, db: d };
  if (process.env.UDYAM_CLOUD === '1') return 'mongodb';
  await Promise.all([
    d.collection('orders').createIndex({ id: 1 }, { unique: true }),
    d.collection('orders').createIndex({ userId: 1 }),
    d.collection('users').createIndex({ id: 1 }, { unique: true }),
    d.collection('users').createIndex({ role: 1, phone: 1 }),
    d.collection('handoffs').createIndex({ id: 1 }, { unique: true }),
    d.collection('audit').createIndex({ at: -1 }),
  ]);

  // First run against an empty database: migrate the existing JSON demo data once.
  if ((await d.collection('orders').estimatedDocumentCount()) === 0 && (await d.collection('users').estimatedDocumentCount()) === 0 && fs.existsSync(FILE)) {
    const old = { ...empty, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
    for (const c of ['orders', 'users', 'handoffs', 'sessions', 'audit']) if (old[c].length) await d.collection(c).insertMany(structuredClone(old[c]));
    await d.collection('counters').updateOne({ _id: 'orderSeq' }, { $set: { value: old.seq } }, { upsert: true });
    console.log(`Store: migrated ${old.orders.length} orders and ${old.users.length} users from app-state.json into MongoDB`);
  }

  const all = (c, sort) => d.collection(c).find({}, sort ? { sort } : {}).toArray().then((x) => x.map(strip));
  const [orders, users, handoffs, sessions, audit, seq] = await Promise.all([
    all('orders', { createdAt: 1 }), all('users'), all('handoffs', { at: -1 }),
    d.collection('sessions').find({}).sort({ at: -1 }).limit(SESSIONS_MAX).toArray().then((x) => x.map(strip).reverse()),
    d.collection('audit').find({}).sort({ at: -1 }).limit(AUDIT_MAX).toArray().then((x) => x.map(strip)),
    d.collection('counters').findOne({ _id: 'orderSeq' }),
  ]);
  state = { orders, users, handoffs, sessions, audit, seq: seq?.value ?? empty.seq };
  console.log(`Store: MongoDB (${d.databaseName}) — ${orders.length} orders, ${users.length} users`);
  return 'mongodb';
}

// ---- AI agent conversations (kept server-side so the customer can't edit the history) ----
const agentChats = new Map();
export async function getAgentChat(id) {
  const request = requestStore.getStore();
  if (request) return request.maps.chats.get(id) ?? null;
  if (agentChats.has(id)) return agentChats.get(id);
  if (!mongo) return null;
  const doc = await mongo.db.collection('agent_chats').findOne({ id });
  if (doc) agentChats.set(id, strip(doc));
  return doc ? agentChats.get(id) : null;
}
export function saveAgentChat(chat) {
  chat.updatedAt = new Date().toISOString();
  const request = requestStore.getStore();
  if (request) {
    const chats = sharedMap('chats', agentChats);
    chats.delete(chat.id);
    chats.set(chat.id, chat);
    if (chats.size > 30) chats.delete(chats.keys().next().value);
    return;
  }
  agentChats.set(chat.id, chat);
  if (agentChats.size > 500) agentChats.delete(agentChats.keys().next().value); // memory cap; MongoDB keeps all
  if (mongo) persist('agent_chats', chat);
}

export const storeKind = () => (mongo ? 'mongodb' : 'json');
export const mongoDb = () => mongo?.db || null;
export const flushStore = () => queue;
export async function closeStore() { await queue; await mongo?.client.close(); }

export const db = {
  get: activeState,
  nextOrderId() {
    const s = activeState();
    s.seq += 1;
    const request = requestStore.getStore();
    if (request) { request.changed = true; return `UD-2026-${s.seq}`; }
    if (mongo) { const v = state.seq; write((d) => d.collection('counters').updateOne({ _id: 'orderSeq' }, { $max: { value: v } }, { upsert: true })); } else saveFile();
    return `UD-2026-${state.seq}`;
  },
  addOrder(o) { activeState().orders.push(o); persist('orders', o); return o; },
  order: (id) => activeState().orders.find((o) => o.id === id),
  updateOrder(id, fn) { const o = db.order(id); if (o) { fn(o); persist('orders', o); } return o; },
  addHandoff(h) { const x = { id: `H${Date.now()}`, at: new Date().toISOString(), status: 'open', ...h }; activeState().handoffs.unshift(x); persist('handoffs', x); },
  updateHandoff(id, fn) { const h = activeState().handoffs.find((x) => x.id === id); if (h) { fn(h); persist('handoffs', h); } return h; },
  logSession(s) { const x = { at: new Date().toISOString(), ...s }; const target = activeState(); target.sessions.push(x); if (target.sessions.length > SESSIONS_MAX) target.sessions.shift(); insert('sessions', x); },
  audit(event, detail = {}) { const x = { at: new Date().toISOString(), event, ...detail }; const target = activeState(); target.audit.unshift(x); target.audit = target.audit.slice(0, AUDIT_MAX); insert('audit', x); },
  user: (id) => activeState().users.find((u) => u.id === id),
  userBy: (fn) => activeState().users.find(fn),
  addUser(u) { const x = { id: `U${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, createdAt: new Date().toISOString(), ...u }; activeState().users.push(x); persist('users', x); return x; },
  // Reset clears demo activity but keeps accounts so people stay able to log in.
  reset() {
    const request = requestStore.getStore();
    if (request) {
      request.state = { ...structuredClone(empty), users: request.state.users };
      request.changed = true;
      return;
    }
    state = { ...structuredClone(empty), users: state.users };
    if (mongo) write(async (d) => {
      await Promise.all(['orders', 'handoffs', 'sessions', 'audit'].map((c) => d.collection(c).deleteMany({})));
      await d.collection('counters').updateOne({ _id: 'orderSeq' }, { $set: { value: empty.seq } }, { upsert: true });
    }); else saveFile();
  },
};
