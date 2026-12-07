import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recommend, price, validateSelection } from '../src/rules.js';
import { validateGstin, normaliseGstin, normaliseUdyam, gstinChecksum } from '../src/ids.js';
import { heuristicExtract } from '../src/advisor.js';

const total = (p) => price(recommend(p).items).monthly;

test('deck bundles price exactly as in the business case', () => {
  assert.equal(total({ businessType: 'CA firm', employees: 5, sites: 1, cityTier: 1, hasGstin: true }), 3118);
  assert.equal(total({ businessType: 'Kirana store', employees: 2, sites: 1, cityTier: 2, hasGstin: false }), 2196);
  assert.equal(total({ businessType: 'Bakery chain', employees: 20, sites: 3, cityTier: 1, hasGstin: true }), 7791);
  assert.equal(total({ businessType: 'Textile unit', employees: 10, sites: 1, cityTier: 2, hasGstin: true }), 10480);
});

test('dental clinic, 8 staff + calls = Rs 4,790 (slide 4 example)', () => {
  const r = recommend({ businessType: 'Dental clinic', employees: 8, sites: 1, cityTier: 1, hasGstin: true, needs: ['calls'] });
  assert.equal(r.bundleName, 'Professional Plus');
  assert.equal(price(r.items).monthly, 4790);
});

test('setup fees and contract length follow the catalogue', () => {
  const q = price(recommend({ businessType: 'Textile unit', employees: 10, sites: 1, cityTier: 2, hasGstin: true }).items);
  assert.equal(q.setup, 40000);
  assert.equal(q.contract, 24);
  const m = price(recommend({ businessType: 'Bakery chain', employees: 20, sites: 3, cityTier: 1, hasGstin: true }).items);
  assert.equal(m.setup, 12000);
});

test('GSTIN-only products are excluded with a reason when there is no GSTIN', () => {
  const r = recommend({ businessType: 'Salon', employees: 3, sites: 1, cityTier: 2, hasGstin: false, needs: ['whatsapp', 'calls'] });
  const ex = r.excluded.map((e) => e.productId);
  assert.ok(ex.includes('P15') && ex.includes('P12'));
  assert.ok(!r.items.some((i) => ['P15', 'P12'].includes(i.productId)));
});

test('tier, size and site rules are enforced', () => {
  const r = recommend({ businessType: 'Restaurant chain', employees: 5, sites: 4, cityTier: 2, hasGstin: true, needs: ['sdwan', 'firewall'] });
  assert.ok(r.excluded.some((e) => e.productId === 'P10')); // SD-WAN needs 10+ staff
  assert.ok(r.excluded.some((e) => e.productId === 'P21')); // firewall needs 10+ staff
  const big = recommend({ businessType: 'CA firm', employees: 60, sites: 1, cityTier: 2, hasGstin: true });
  assert.ok(!big.items.some((i) => i.productId === 'P03')); // 1G fibre is tier-1 only
});

test('dependencies: CCTV without broadband is rejected when the owner edits the quote', () => {
  const profile = { businessType: 'Kirana store', employees: 2, sites: 1, cityTier: 2, hasGstin: false };
  const errs = validateSelection(profile, [{ productId: 'P23', qty: 2, selected: true }, { productId: 'P07', qty: 1, selected: true }]);
  assert.ok(errs.some((e) => e.productId === 'P23'));
  assert.ok(errs.some((e) => e.productId === null)); // no connectivity
});

test('GSTIN checksum, X in PAN, OCR clean-up', () => {
  assert.ok(validateGstin('32TTNXB7384T1ZW').ok);
  assert.equal(validateGstin('32TTNXB7384T1ZA').reason, 'checksum');
  assert.equal(gstinChecksum('19EOGXH4115Y1Z'), 'L');
  assert.equal(normaliseGstin('19E0GXH4115Y1ZL'), '19EOGXH4115Y1ZL');
  assert.equal(normaliseGstin('07CPCXNO398P1ZT'), '07CPCXN0398P1ZT');
  assert.equal(normaliseUdyam('UDYAM-DL-00- 9565547'), 'UDYAM-DL-00-9565547');
});

test('advisor understands Hindi and English descriptions offline', () => {
  const e = heuristicExtract('Dental clinic in Pune, 8 staff, one location, GST registered. Need internet and call handling');
  assert.equal(e.businessType, 'Dental Clinic'); assert.equal(e.employees, 8); assert.equal(e.sites, 1);
  assert.equal(e.city, 'Pune'); assert.equal(e.hasGstin, true); assert.ok(e.needs.includes('calls'));
  const h = heuristicExtract('लखनऊ में मेरी किराना दुकान है, 3 लोग काम करते हैं, GST नहीं है');
  assert.equal(h.businessType, 'Kirana store'); assert.equal(h.employees, 3); assert.equal(h.hasGstin, false); assert.equal(h.city, 'Lucknow');
  assert.equal(heuristicExtract('नहीं', 'hasGstin').hasGstin, false);
});
