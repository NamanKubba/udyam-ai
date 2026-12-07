import express from 'express';
import cors from 'cors';
import multer from 'multer';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { catalogue, leads, productById, loadReferenceData, hasSample, getSample } from './data.js';
import { chatTurn } from './advisor.js';
import { recommend, price, validateSelection, NEEDS, BUNDLES, SEGMENTS, addDays } from './rules.js';
import { verifyKyc, SLOTS } from './kyc.js';
import { db, initStore, storeKind, mongoDb, sharedMap, withCloudStore } from './store.js';
import { score, model, trainModel } from './propensity.js';
import { maskGstin } from './ids.js';
import { llmEnabled, llmStats } from './llm.js';
import { agentChat, agentEnabled, agentStats, AGENT_MODEL, agentProvider } from './agent.js';
import { authenticate, requireUser, requireAdmin, checkPassword, signToken, publicUser, seedAdmin, revokeAdminSession } from './auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cloud = process.env.UDYAM_CLOUD === '1';
const app = express();
app.use(cors());
app.use(['/api/auth', '/api/admin'], (_, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
app.use(express.json({ limit: '200kb' }));
app.use(authenticate);
// Documents stay in memory only for the duration of the request; never written to disk.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 6 * 1024 * 1024, files: 4 } });

const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => { console.error(e); res.status(500).json({ error: 'Something went wrong' }); });

app.get('/api/health', (_, res) => res.json({ ok: true, llm: llmEnabled(), llmModel: llmEnabled() ? (process.env.LLM_MODEL || 'claude-haiku-5-5') : null, llmGuardrails: llmStats, agent: agentEnabled() ? { provider: agentProvider(), model: AGENT_MODEL(), ...agentStats } : null, store: storeKind(), products: catalogue.length }));
app.get('/api/catalogue', (_, res) => res.json({ catalogue, needs: NEEDS, bundles: BUNDLES, segments: SEGMENTS }));

// ---------------- Auth ----------------
const localAttempts = new Map();
const attempts = () => sharedMap('attempts', localAttempts);
function throttled(key, limit = 10) {
  const entries = attempts();
  const now = Date.now(), a = (entries.get(key) || []).filter((t) => now - t < 15 * 60 * 1000);
  entries.set(key, a);
  return a.length >= limit;
}
const fail = (key) => {
  const entries = attempts();
  entries.set(key, [...(entries.get(key) || []), Date.now()]);
};

// Customer login: mobile number + one-time password.
// No SMS gateway is wired up yet, so in demo mode (default) the code is logged and returned to the client.
// Set OTP_DEMO=false once a real SMS provider is plugged into sendSms().
const OTP_DEMO = process.env.OTP_DEMO !== 'false';
const localOtps = new Map();
const otps = () => sharedMap('otps', localOtps);
const sha = (x) => crypto.createHash('sha256').update(x).digest('hex');
function sendSms(phone, text) { console.log(`[SMS to ••••••${phone.slice(-4)}] ${text}`); }

app.post('/api/auth/otp/request', (req, res) => {
  const ph = String(req.body?.phone || '').trim();
  if (!/^[6-9]\d{9}$/.test(ph)) return res.status(422).json({ error: 'Enter a valid 10-digit mobile number' });
  if (cloud && !/^99999999\d{2}$/.test(ph)) return res.status(422).json({ error: 'Use a demo number from 9999999900 through 9999999999.' });
  const prev = otps().get(ph);
  if (prev && Date.now() - prev.sentAt < 30_000) return res.status(429).json({ error: 'Please wait 30 seconds before requesting a new code' });
  if (throttled(`otp:${ph}`)) return res.status(429).json({ error: 'Too many codes requested. Try again in 15 minutes.' });
  fail(`otp:${ph}`);
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  otps().set(ph, { hash: sha(`${ph}:${code}`), exp: Date.now() + 5 * 60_000, tries: 0, sentAt: Date.now() });
  if (!cloud) sendSms(ph, `Your Udyam AI login code is ${code}. Valid for 5 minutes.`);
  const isNew = !db.userBy((u) => u.role === 'customer' && u.phone === ph);
  res.json({ sent: true, isNew, ...(OTP_DEMO ? { demoOtp: code } : {}) });
});

app.post('/api/auth/otp/verify', (req, res) => {
  const ph = String(req.body?.phone || '').trim(), code = String(req.body?.otp || '').trim();
  const entries = otps();
  const o = entries.get(ph);
  if (!o || o.exp < Date.now()) { entries.delete(ph); return res.status(400).json({ error: 'Code expired — request a new one' }); }
  if (++o.tries > 5) { entries.delete(ph); return res.status(429).json({ error: 'Too many wrong codes — request a new one' }); }
  const a = Buffer.from(sha(`${ph}:${code}`)), b = Buffer.from(o.hash);
  if (!crypto.timingSafeEqual(a, b)) return res.status(401).json({ error: 'Incorrect code' });
  let u = db.userBy((x) => x.role === 'customer' && x.phone === ph);
  if (!u) {
    const name = String(req.body?.name || '').trim().slice(0, 60);
    if (!name) return res.status(422).json({ error: 'Enter your name' });
    u = db.addUser({ role: 'customer', name, phone: ph, phoneVerified: true });
    db.audit('customer_signup', { user: u.id });
  }
  entries.delete(ph);
  claimOrders(u);
  db.audit('customer_login', { user: u.id });
  res.json({ token: signToken(u), user: publicUser(u) });
});

app.post('/api/auth/login', (req, res) => {
  // Password login is for back-office staff only; customers use OTP.
  const { login = '', password = '' } = req.body || {};
  const role = 'admin', id = String(login).trim(), key = `${role}:${id}`;
  if (throttled(key, 5)) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  const u = db.userBy((x) => x.role === 'admin' && x.username === id);
  if (!u || !checkPassword(password, u.password)) { fail(key); return res.status(401).json({ error: 'Incorrect login or password' }); }
  attempts().delete(key);
  db.audit(`${role}_login`, { user: u.id });
  res.json({ token: signToken(u), user: publicUser(u) });
});

app.get('/api/auth/me', requireUser, (req, res) => res.json({ user: publicUser(req.user) }));
app.post('/api/auth/logout', requireUser, (req, res) => {
  revokeAdminSession(req);
  res.sendStatus(204);
});

// Orders placed before accounts existed carry only a contact phone. The phone is OTP-verified,
// so unclaimed orders with the same number are linked to this account.
function claimOrders(u) {
  if (u.role !== 'customer' || !u.phone) return;
  const mine = db.get().orders.filter((o) => !o.userId && o.contact?.phone === u.phone);
  for (const o of mine) db.updateOrder(o.id, (x) => { x.userId = u.id; });
  if (mine.length) db.audit('orders_claimed', { user: u.id, orders: mine.map((o) => o.id).join(',') });
}

// Customer's own orders
app.get('/api/my/orders', requireUser, (req, res) => {
  claimOrders(req.user);
  const mine = db.get().orders.filter((o) => o.userId === req.user.id).slice().reverse();
  res.json({ orders: mine.map((o) => ({ id: o.id, createdAt: o.createdAt, bundle: o.bundleName, monthly: o.quote.monthly, status: o.status, kyc: o.kyc.decision, expectedActivation: o.expectedActivation })) });
});

// Customers may only touch their own orders; admins may see all.
function ownOrder(req, res) {
  const o = db.order(String(req.params.id).toUpperCase());
  if (!o || (req.user.role !== 'admin' && o.userId !== req.user.id)) { res.status(404).json({ error: 'Order not found' }); return null; }
  return o;
}

// ---------------- Advisor ----------------
app.post('/api/advisor/chat', wrap(async (req, res) => {
  const { session = {}, text = '' } = req.body || {};
  const out = await chatTurn(session, String(text).slice(0, 500));
  if (out.handoff) {
    db.addHandoff({ reason: 'Owner asked for a person', stage: 'advisor', lang: session.lang, profile: out.session.profile });
  }
  if (out.recommendation) db.logSession({ event: 'recommended', segment: out.recommendation.segment, bundle: out.recommendation.bundleName });
  if (!text) db.logSession({ event: 'chat_started' });
  res.json(out);
}));

// ---------------- AI agent advisor (needs ANTHROPIC_API_KEY) ----------------
app.get('/api/advisor/mode', (_, res) => res.json({ agent: agentEnabled() }));
app.post('/api/agent/chat', requireUser, wrap(async (req, res) => {
  if (!agentEnabled()) return res.status(503).json({ error: 'AI advisor is not configured', fallback: true });
  const { chatId, text = '', lang = 'en' } = req.body || {};
  try {
    const out = await agentChat({ chatId, text: String(text), lang, userId: req.user.id });
    if (!String(text).trim()) db.logSession({ event: 'chat_started', mode: 'agent' });
    if (out.recommendation) db.logSession({ event: 'recommended', mode: 'agent', segment: out.recommendation.segment, bundle: out.recommendation.bundleName });
    res.json(out);
  } catch (e) {
    console.error('[agent] turn failed:', e.status || '', e.message);
    res.status(503).json({ error: lang === 'hi' ? 'AI सलाहकार अभी उपलब्ध नहीं है — कृपया दोबारा कोशिश करें।' : 'The AI advisor is unavailable right now — please try again.', fallback: true });
  }
}));

// ---------------- Quote ----------------
app.post('/api/quote', (req, res) => {
  const { profile, items } = req.body || {};
  if (!profile || !Array.isArray(items)) return res.status(400).json({ error: 'profile and items required' });
  const clean = items.map((i) => ({ productId: String(i.productId), qty: Math.round(+i.qty), selected: !!i.selected, kind: i.kind, need: i.need }));
  const errors = validateSelection(profile, clean);
  res.json({ errors, quote: price(clean.filter((i) => !errors.some((e) => e.productId === i.productId))) });
});

// ---------------- Orders ----------------
const STAGES = [
  { key: 'quote_accepted', en: 'Order request submitted', hi: 'ऑर्डर अनुरोध जमा' },
  { key: 'kyc_verified', en: 'Business verified (KYC)', hi: 'बिज़नेस सत्यापित (KYC)' },
  { key: 'payment_authorised', en: 'Payment authorised', hi: 'भुगतान अधिकृत' },
  { key: 'installation_scheduled', en: 'Installation scheduled', hi: 'इंस्टॉलेशन तय' },
  { key: 'installed', en: 'Installed', hi: 'इंस्टॉल हुआ' },
  { key: 'activated', en: 'Activated — payment captured', hi: 'सक्रिय — भुगतान लिया गया' },
];
const iso = (d) => d.toISOString().slice(0, 10);

function notify(o, en, hi) {
  o.notifications.unshift({ at: new Date().toISOString(), channel: 'WhatsApp', en, hi });
  o.notifications.unshift({ at: new Date().toISOString(), channel: 'SMS', en, hi });
}
function setStage(o, key) {
  o.status = key;
  const st = o.timeline.find((t) => t.key === key);
  st.doneAt = new Date().toISOString();
  notify(o, `Order ${o.id}: ${st.en}.`, `ऑर्डर ${o.id}: ${st.hi}।`);
}
// A check that started but never finished (server crashed / restarted mid-OCR) is shown as pending.
const KYC_TIMEOUT_MS = +(process.env.KYC_TIMEOUT_MS || 90_000);
function kycView(k) {
  if (k?.checkingSince && Date.now() - Date.parse(k.checkingSince) > KYC_TIMEOUT_MS + 30_000) {
    const { checkingSince, ...rest } = k;
    return { ...rest, decision: 'pending', pendingReason: 'system' };
  }
  return k;
}
function publicOrder(o) {
  return { ...o, kyc: kycView(o.kyc), contact: o.contact ? { name: o.contact.name, phone: o.contact.phone ? `••••••${o.contact.phone.slice(-4)}` : '' } : null };
}

app.post('/api/orders', requireUser, (req, res) => {
  const { profile, items, contact = {}, lang = 'en' } = req.body || {};
  if (!profile || !Array.isArray(items)) return res.status(400).json({ error: 'profile and items required' });
  const clean = items.map((i) => ({ productId: String(i.productId), qty: Math.round(+i.qty), selected: !!i.selected, kind: i.kind, need: i.need }));
  const errors = validateSelection(profile, clean);
  if (errors.length) return res.status(422).json({ errors });
  if (contact.phone && !/^[6-9]\d{9}$/.test(String(contact.phone))) return res.status(422).json({ errors: [{ reason: { en: 'Enter a valid 10-digit mobile number', hi: 'सही 10 अंकों का मोबाइल नंबर डालें' } }] });
  const quote = price(clean);
  const now = new Date();
  const o = {
    id: db.nextOrderId(),
    userId: req.user.id,
    createdAt: now.toISOString(),
    lang,
    profile: { businessType: profile.businessType, segment: profile.segment, employees: profile.employees, sites: profile.sites, city: profile.city, cityTier: profile.cityTier, hasGstin: profile.hasGstin },
    bundleName: recommend(profile).bundleName,
    quote,
    contact: { name: String(contact.name || req.user.name || '').slice(0, 60), phone: String((cloud ? req.user.phone : contact.phone || req.user.phone) || '') },
    status: 'quote_accepted',
    kyc: { attempts: 0, decision: null },
    payment: { status: 'not_started' },
    timeline: STAGES.map((s, i) => ({
      ...s,
      expected: iso(i < 3 ? now : i === 3 ? addDays(now, 1) : addDays(now, 1 + quote.installDays)),
      doneAt: null,
    })),
    notifications: [],
  };
  o.expectedActivation = o.timeline.at(-1).expected;
  setStage(o, 'quote_accepted');
  db.addOrder(o);
  db.audit('order_created', { order: o.id, monthly: quote.monthly });
  res.json(publicOrder(o));
});

app.get('/api/orders/:id', requireUser, (req, res) => {
  const o = ownOrder(req, res);
  if (!o) return;
  res.json(publicOrder(o));
});

// ---------------- Smart KYC ----------------
const DEMO_FILES = { gst: 'gst_certificate', udyam: 'udyam_certificate', id: 'signatory_id', address: 'address_proof' };
app.get('/api/kyc/demo', (_, res) => {
  const list = [];
  for (let i = 1; i <= 12; i++) {
    const k = `K${String(i).padStart(2, '0')}`;
    list.push({ id: k, docs: Object.fromEntries(Object.entries(DEMO_FILES).map(([s, f]) => [s, hasSample(`${k}_${f}.png`) ? `/api/kyc/demo/${k}_${f}.png` : null])) });
  }
  res.json({ applicants: list, slots: SLOTS });
});
app.get('/api/kyc/demo/:file', wrap(async (req, res) => {
  const f = path.basename(req.params.file);
  if (!/^K\d{2}_[a-z_]+\.png$/.test(f)) return res.status(400).end();
  const buf = await getSample(f);
  if (!buf) return res.status(404).end();
  res.set('cache-control', 'public, max-age=3600').type('png').send(buf);
}));

app.post('/api/orders/:id/kyc', requireUser, upload.fields(Object.keys(SLOTS).map((name) => ({ name, maxCount: 1 }))), wrap(async (req, res) => {
  const o = ownOrder(req, res);
  if (!o) return;
  if (req.body.consent !== 'true') return res.status(400).json({ error: 'Consent is required before documents can be processed' });
  const docs = {};
  for (const slot of Object.keys(SLOTS)) {
    const f = req.files?.[slot]?.[0];
    if (f) {
      if (cloud) return res.status(422).json({ error: 'Choose sample documents for the hosted demo.' });
      if (!/^image\/(png|jpe?g|webp)$/.test(f.mimetype)) return res.status(415).json({ error: `${SLOTS[slot].en}: upload a PNG/JPG photo or scan` });
      docs[slot] = f.buffer;
    } else if (req.body[`demo_${slot}`]) {
      const name = path.basename(String(req.body[`demo_${slot}`]));
      if (/^K\d{2}_[a-z_]+\.png$/.test(name)) { const buf = await getSample(name); if (buf) docs[slot] = buf; }
    }
  }
  if (o.kyc.decision === 'verified') return res.json({ ...o.kyc, alreadyVerified: true });
  if (o.kyc.checkingSince && Date.now() - Date.parse(o.kyc.checkingSince) < KYC_TIMEOUT_MS + 30_000) {
    return res.status(409).json({ error: 'Your documents are already being checked — please wait a moment', checking: true });
  }
  db.updateOrder(o.id, (x) => { x.kyc.checkingSince = new Date().toISOString(); });

  let result;
  try {
    let timer;
    result = await Promise.race([
      verifyKyc(docs, {}),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('KYC check timed out')), KYC_TIMEOUT_MS); }),
    ]).finally(() => clearTimeout(timer));
  } catch (e) {
    // Our fault, not the customer's: don't count it as a failed attempt, don't show document errors.
    console.error('KYC system error', o.id, e);
    for (const k of Object.keys(docs)) docs[k] = null;
    const x = db.updateOrder(o.id, (x) => {
      const { checkingSince, ...k } = x.kyc;
      x.kyc = { ...k, decision: 'pending', pendingReason: 'system', docStatus: null, checks: null, systemErrors: (k.systemErrors || 0) + 1, at: new Date().toISOString() };
      notify(x, `Order ${x.id}: we could not finish checking your documents due to a problem on our side. Please try again. No payment has been taken.`,
        `ऑर्डर ${x.id}: हमारी तरफ़ की समस्या से दस्तावेज़ जाँच पूरी नहीं हुई। कृपया फिर से कोशिश करें। कोई भुगतान नहीं लिया गया।`);
    });
    db.audit('kyc_system_error', { order: o.id, error: String(e.message).slice(0, 120) });
    if (x.kyc.systemErrors === 2) db.addHandoff({ reason: 'KYC could not run (system error) twice', stage: 'kyc', order: o.id, profile: o.profile });
    return res.status(503).json({ error: 'We could not finish checking your documents. This is a problem on our side, not with your documents.', pending: true, retryable: true });
  }
  // drop buffers immediately (data minimisation)
  for (const k of Object.keys(docs)) docs[k] = null;
  db.updateOrder(o.id, (x) => {
    x.kyc = { attempts: x.kyc.attempts + 1, systemErrors: 0, decision: result.decision, docStatus: result.docStatus, checks: result.checks, summary: result.summary, at: new Date().toISOString() };
    if (result.decision === 'verified' && x.status === 'quote_accepted') setStage(x, 'kyc_verified');
    else if (result.decision !== 'verified') notify(x, `Order ${x.id}: KYC needs attention — open your tracker to fix it. No payment has been taken.`, `ऑर्डर ${x.id}: KYC में सुधार चाहिए — ट्रैकर खोलें। कोई भुगतान नहीं लिया गया।`);
  });
  db.audit('kyc_checked', { order: o.id, decision: result.decision, gstin: result.summary.gstin });
  if (result.decision !== 'verified' && o.kyc.attempts >= 2) {
    db.addHandoff({ reason: `KYC ${result.decision} after ${o.kyc.attempts} attempts`, stage: 'kyc', order: o.id, profile: o.profile, business: result.summary.businessName });
  }
  res.json(result);
}));

app.post('/api/orders/:id/pay', requireUser, (req, res) => {
  const o = ownOrder(req, res);
  if (!o) return;
  if (o.kyc.decision !== 'verified') return res.status(409).json({ error: 'Payment is only possible after KYC is verified' });
  if (o.payment.status !== 'not_started') return res.json(publicOrder(o));
  const method = ['upi', 'card', 'netbanking'].includes(req.body?.method) ? req.body.method : 'upi';
  db.updateOrder(o.id, (x) => {
    x.payment = { status: 'authorised', method, mode: 'TEST', ref: `pay_test_${Date.now().toString(36)}`, amountAuthorised: x.quote.setup + x.quote.monthlyWithGst };
    setStage(x, 'payment_authorised');
    setStage(x, 'installation_scheduled');
    const t = x.timeline.find((s) => s.key === 'installation_scheduled');
    notify(x, `Technician visit booked for ${t.expected}. Expected activation ${x.expectedActivation}.`, `तकनीशियन ${t.expected} को आएगा। सक्रियता की तारीख ${x.expectedActivation}।`);
  });
  db.audit('payment_authorised', { order: o.id });
  res.json(publicOrder(db.order(o.id)));
});

// ---------------- Back office ----------------
app.use('/api/admin', requireAdmin);
app.post('/api/admin/orders/:id/advance', (req, res) => {
  const o = db.order(req.params.id.toUpperCase());
  if (!o) return res.status(404).json({ error: 'Order not found' });
  const idx = STAGES.findIndex((s) => s.key === o.status);
  if (o.status === 'quote_accepted' || o.status === 'kyc_verified') return res.status(409).json({ error: 'Waiting for the customer (KYC / payment)' });
  if (idx >= STAGES.length - 1) return res.json(publicOrder(o));
  db.updateOrder(o.id, (x) => {
    setStage(x, STAGES[idx + 1].key);
    if (x.status === 'activated') x.payment.status = 'captured';
  });
  res.json(publicOrder(db.order(o.id)));
});

const FUNNEL = ['Lead', 'Contacted', 'Needs assessed', 'Quote accepted', 'KYC complete', 'Activated'];
const ADDRESSABLE = ['Owner had no time for a visit', 'Visit not scheduled by sales', 'Quote too complex to understand', 'Quote took too long to arrive', 'Missing GST or Udyam document', 'Found paperwork too long', 'Authorised signatory not available', 'Document details did not match'];
app.get('/api/admin/overview', (_, res) => {
  const reached = (l, st) => FUNNEL.indexOf(l.stage_reached) >= FUNNEL.indexOf(st);
  const funnel = FUNNEL.map((st) => ({ stage: st, count: leads.filter((l) => reached(l, st)).length }));
  const act = leads.filter((l) => l.outcome === 'Activated');
  const spend = leads.reduce((s, l) => s + l.acquisition_cost_inr, 0);
  const segs = Object.values(SEGMENTS).map((seg) => {
    const ls = leads.filter((l) => l.segment === seg), a = ls.filter((l) => l.outcome === 'Activated');
    return { segment: seg, leads: ls.length, conversion: +(a.length / ls.length * 100).toFixed(1), churn: +(a.filter((l) => l.churned_within_6_months === 'Y').length / (a.length || 1) * 100).toFixed(1) };
  });
  const drops = {};
  for (const l of leads) if (l.drop_reason) drops[l.drop_reason] = (drops[l.drop_reason] || 0) + 1;
  const st = db.get();
  const live = {
    chats: st.sessions.filter((s) => s.event === 'chat_started').length,
    recommended: st.sessions.filter((s) => s.event === 'recommended').length,
    orders: st.orders.length,
    kycVerified: st.orders.filter((o) => o.kyc.decision === 'verified').length,
    paid: st.orders.filter((o) => o.payment.status !== 'not_started').length,
    activated: st.orders.filter((o) => o.status === 'activated').length,
  };
  res.json({
    baseline: {
      funnel,
      conversion: +(act.length / leads.length * 100).toFixed(1),
      avgDays: +(act.reduce((s, l) => s + l.days_lead_to_activation, 0) / act.length).toFixed(1),
      chases: +(act.reduce((s, l) => s + l.customer_follow_up_calls, 0) / act.length).toFixed(1),
      cac: Math.round(spend / act.length),
      churn: +(act.filter((l) => l.churned_within_6_months === 'Y').length / act.length * 100).toFixed(1),
      segments: segs,
      drops: Object.entries(drops).sort((a, b) => b[1] - a[1]).map(([reason, count]) => ({ reason, count, addressable: ADDRESSABLE.includes(reason) })),
    },
    live,
    orders: st.orders.slice().reverse().map((o) => ({ id: o.id, business: o.kyc.summary?.businessName || o.profile.businessType, bundle: o.bundleName, monthly: o.quote.monthly, status: o.status, kyc: o.kyc.decision, expectedActivation: o.expectedActivation })),
    handoffs: st.handoffs,
    audit: st.audit.slice(0, 30),
  });
});

app.get('/api/admin/propensity', (_, res) => {
  // Leads that stalled before needs assessment for reasons a call could fix — rank by propensity.
  const pool = leads.filter((l) => l.outcome === 'Dropped' && ['Lead', 'Contacted'].includes(l.stage_reached) && !/invalid number|Not interested/.test(l.drop_reason));
  const ranked = pool.map((l) => ({
    leadId: l.lead_id, business: l.business_name, type: l.business_type, segment: l.segment, city: l.city, source: l.lead_source,
    gstin: maskGstin(l.gstin), language: l.preferred_language, dropReason: l.drop_reason, score: +score(l).toFixed(3),
  })).sort((a, b) => b.score - a.score);
  res.json({ model, total: pool.length, top: ranked.slice(0, 30) });
});

app.post('/api/admin/handoffs/:id', (req, res) => {
  const h = db.updateHandoff(req.params.id, (x) => { x.status = req.body?.status || 'assigned'; x.assignee = req.body?.assignee || 'Field sales'; });
  res.json(h || {});
});
app.post('/api/admin/reset', (_, res) => { db.reset(); res.json({ ok: true }); });

// ---------------- static client ----------------
const dist = path.join(__dirname, '..', '..', 'client', 'dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^\/(?!api).*/, (_, res) => res.sendFile(path.join(dist, 'index.html')));
}

const PORT = process.env.PORT || 8080;
if (cloud) {
  if (!process.env.MONGODB_URI || !process.env.AUTH_SECRET || !process.env.ADMIN_PASSWORD) {
    throw new Error('Cloud demo requires MONGODB_URI, AUTH_SECRET and ADMIN_PASSWORD.');
  }
  await initStore();
  trainModel();
} else if (process.env.NODE_ENV !== 'test') {
  await initStore();
  await loadReferenceData(mongoDb());
  trainModel();
  seedAdmin();
  app.listen(PORT, () => console.log(`Udyam AI running on http://localhost:${PORT}  (AI agent: ${agentEnabled() ? `${agentProvider()} / ${AGENT_MODEL()}` : 'off — offline advisor'})`));
}
export default cloud ? async (req, res) => {
  try {
    await withCloudStore(req, res, (request, response) => {
      if (request.url.split('?')[0] === '/api/auth/login') seedAdmin();
      app(request, response);
    });
  } catch (error) {
    console.error('Deployment store unavailable:', error.code ?? error.name);
    if (res.headersSent || res.destroyed) return;
    res.statusCode = 503;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ error: 'The demo is temporarily unavailable.' }));
  }
} : app;
