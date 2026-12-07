// Guardrails that stop LLM hallucinations from reaching the customer. Deterministic: no API key needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groundExtraction, mergeExtractions, checkExplanation, HUMAN_RE } from '../src/advisor.js';

test('hands off only when the owner asks for a person', () => {
  for (const yes of ['can someone call me', 'please call me back', 'I want to talk to a human', 'connect me with a salesperson', 'मुझे किसी से बात करनी है', 'कृपया कॉल करें'])
    assert.ok(HUMAN_RE.test(yes), yes);
  for (const no of ['we have 15 persons working', 'I am an insurance agent', 'travel agency with 4 staff', 'personal care salon', 'we need call routing for reception'])
    assert.ok(!HUMAN_RE.test(no), no);
});

// Shape the model returns (every field present; null = not stated).
const blank = () => ({
  businessType: null, employees: null, sites: null, city: null, hasGstin: null, needs: [],
  cameras: null, machines: null, lines: null, vehicles: null, wantsHuman: false,
  evidence: { businessType: null, employees: null, sites: null, city: null, hasGstin: null, needs: null, cameras: null, machines: null, lines: null, vehicles: null, wantsHuman: null },
});
const ai = (fields, evidence) => ({ ...blank(), ...fields, evidence: { ...blank().evidence, ...evidence } });

test('keeps values backed by the customer\'s own words', () => {
  const msg = 'pune mein dental clinic hai, 8 log kaam karte hain';
  const out = groundExtraction(ai({ businessType: 'Dental clinic', employees: 8, city: 'Pune' }, { businessType: 'dental clinic', employees: '8 log', city: 'pune' }), msg, null);
  assert.deepEqual(out, { businessType: 'Dental clinic', employees: 8, city: 'Pune', cityTier: 1 });
});

test('drops a value whose evidence is not in the message (invented)', () => {
  const out = groundExtraction(ai({ employees: 12, city: 'Pune' }, { employees: '12 staff', city: 'pune' }), 'clinic in pune', null);
  assert.equal(out.employees, undefined);
  assert.equal(out.city, 'Pune');
});

test('drops a number that does not match the quoted number', () => {
  const out = groundExtraction(ai({ employees: 80 }, { employees: '8 log' }), 'humare yahan 8 log hain', null);
  assert.equal(out.employees, undefined);
});

test('drops a guessed number with no number in the evidence', () => {
  const out = groundExtraction(ai({ employees: 5 }, { employees: 'small team' }), 'we are a small team', null);
  assert.equal(out.employees, undefined);
});

test('"just me" counts as 1 employee', () => {
  assert.equal(groundExtraction(ai({ employees: 1 }, { employees: 'just me' }), 'its just me running the shop', null).employees, 1);
});

test('drops out-of-range numbers', () => {
  assert.equal(groundExtraction(ai({ sites: 9000 }, { sites: '9000 branches' }), 'we have 9000 branches', null).sites, undefined);
});

test('keeps "no GST" (false is real information)', () => {
  assert.equal(groundExtraction(ai({ hasGstin: false }, { hasGstin: 'no gst' }), 'no GST yet', 'hasGstin').hasGstin, false);
});

test('unknown city is only accepted as a direct answer to "which city?"', () => {
  assert.equal(groundExtraction(ai({ city: 'Atlantis' }, { city: 'atlantis' }), 'shop in atlantis', null).city, undefined);
  const out = groundExtraction(ai({ city: 'Chhota Udepur' }, { city: 'chhota udepur' }), 'Chhota Udepur', 'city');
  assert.equal(out.city, 'Chhota Udepur');
  assert.equal(out.cityUnknown, true);
});

test('Hindi evidence works', () => {
  const msg = 'हमारी 3 दुकानें हैं जयपुर में, बिलिंग और कैमरा चाहिए';
  const out = groundExtraction(ai({ sites: 3, city: 'Jaipur', needs: ['pos', 'cctv'] }, { sites: '3 दुकानें', city: 'जयपुर', needs: 'बिलिंग और कैमरा' }), msg, null);
  assert.equal(out.sites, 3);
  assert.equal(out.city, 'Jaipur');
  assert.deepEqual(out.needs, ['pos', 'cctv']);
});

test('evidence matching ignores punctuation the model adds', () => {
  assert.equal(groundExtraction(ai({ employees: 8 }, { employees: '8 log,' }), 'hamare 8 log kaam karte hain', null).employees, 8);
});

test('Hindi (Devanagari) digits are understood', () => {
  assert.equal(groundExtraction(ai({ employees: 8 }, { employees: '८ लोग' }), 'हमारे यहाँ ८ लोग काम करते हैं', null).employees, 8);
});

test('an unknown need is dropped on its own; valid needs survive', () => {
  const out = groundExtraction(ai({ needs: ['pos', 'teleporter'], city: 'Pune' }, { needs: 'billing', city: 'pune' }), 'billing chahiye, pune', null);
  assert.deepEqual(out.needs, ['pos']);
  assert.equal(out.city, 'Pune');
});

test('fractional numbers are dropped', () => {
  assert.equal(groundExtraction(ai({ sites: 2.5 }, { sites: '2 outlets' }), 'we have 2 outlets', null).sites, undefined);
});

test('checked LLM values win on conflict; keyword parser fills gaps; needs are combined', () => {
  const merged = mergeExtractions(
    { employees: 40, businessType: 'Boutique', sites: 1, needs: ['internet'] },
    { employees: 1, businessType: 'Boutique', needs: ['pos'] },
  );
  assert.equal(merged.employees, 1);      // "my brother's factory has 40 workers but I run a boutique alone"
  assert.equal(merged.sites, 1);          // only the keyword parser found it
  assert.deepEqual(merged.needs, ['internet', 'pos']);
});

test('a known city beats an unrecognised one', () => {
  const m1 = mergeExtractions({ city: 'Pune', cityTier: 1 }, { city: 'Hinjewadi', cityTier: 2, cityUnknown: true });
  assert.deepEqual([m1.city, m1.cityUnknown], ['Pune', undefined]);
  const m2 = mergeExtractions({ city: 'Hinjewadi', cityTier: 2, cityUnknown: true }, { city: 'Pune', cityTier: 1 });
  assert.deepEqual([m2.city, m2.cityTier, m2.cityUnknown], ['Pune', 1, undefined]);
});

// ---- explanation validator ----
const ctx = {
  lang: 'en',
  profile: { employees: 8, sites: 1 },
  included: [{ productId: 'P02', qty: 1 }, { productId: 'P16', qty: 8 }, { productId: 'P17', qty: 1 }, { productId: 'P20', qty: 8 }],
};

test('accepts a grounded explanation (product names with numbers are fine)', () => {
  assert.equal(checkExplanation('Your clinic has 8 staff, so Biz Fibre 300 keeps appointments online and every person gets a work email. Backup and security protect patient records.', ctx), null);
});

test('rejects prices, offers and guarantees', () => {
  assert.match(checkExplanation('All this for just ₹2,999 a month.', ctx), /price/);
  assert.match(checkExplanation('Installation is free.', ctx), /price/);
  assert.match(checkExplanation('We guarantee zero downtime.', ctx), /price/);
});

test('rejects numbers we never gave it', () => {
  assert.match(checkExplanation('It supports 50 devices at once.', ctx), /unexpected number 50/);
});

test('rejects products that are not in the bundle', () => {
  assert.match(checkExplanation('It also includes Cloud CCTV for your reception.', ctx), /not in bundle: Cloud CCTV/);
});

test('rejects the wrong language', () => {
  assert.match(checkExplanation('Your clinic needs reliable internet.', { ...ctx, lang: 'hi' }), /Hindi/);
  assert.equal(checkExplanation('आपके क्लिनिक के 8 लोगों के लिए इंटरनेट, ईमेल और बैकअप सबसे सही है।', { ...ctx, lang: 'hi' }), null);
});
