// Lead propensity score: logistic regression trained at start-up on the historical leads (MongoDB `leads`)
// (target = Activated). Used by the back-office to decide which leads field sales should call.
import { leads } from './data.js';

const SOURCES = ['Field sales', 'Website form', 'Channel partner', 'Inbound call', 'Referral', 'WhatsApp campaign'];
const SEGS = ['Micro retail & services', 'Professional offices', 'Small multi-site businesses', 'Small manufacturers'];
const NET = ['Mobile hotspot', 'Home broadband', 'Business broadband', 'Leased line', 'None'];

export const FEATURES = [
  'bias', 'has_gstin', 'has_udyam', 'tier1', 'log_employees', 'log_sites', 'log_spend', 'english',
  ...SOURCES.slice(1).map((s) => `src:${s}`), ...SEGS.slice(1).map((s) => `seg:${s}`), ...NET.slice(1).map((s) => `net:${s}`),
];

export function featurise(l) {
  return [
    1, l.has_gstin === 'Y' ? 1 : 0, l.has_udyam === 'Y' ? 1 : 0, l.city_tier === 1 ? 1 : 0,
    Math.log1p(l.employee_count), Math.log1p(l.num_sites), Math.log1p(l.monthly_telecom_spend_inr) / 5,
    l.preferred_language === 'English' ? 1 : 0,
    ...SOURCES.slice(1).map((s) => (l.lead_source === s ? 1 : 0)),
    ...SEGS.slice(1).map((s) => (l.segment === s ? 1 : 0)),
    ...NET.slice(1).map((s) => (l.current_internet === s ? 1 : 0)),
  ];
}
const sig = (z) => 1 / (1 + Math.exp(-z));

function train(rows, epochs = 400, lr = 0.3, l2 = 1e-3) {
  const X = rows.map(featurise), y = rows.map((l) => (l.outcome === 'Activated' ? 1 : 0));
  const w = new Array(X[0].length).fill(0);
  for (let e = 0; e < epochs; e++) {
    const g = new Array(w.length).fill(0);
    for (let i = 0; i < X.length; i++) {
      const err = sig(X[i].reduce((s, v, j) => s + v * w[j], 0)) - y[i];
      for (let j = 0; j < w.length; j++) g[j] += err * X[i][j];
    }
    for (let j = 0; j < w.length; j++) w[j] -= lr * (g[j] / X.length + (j ? l2 * w[j] : 0));
  }
  return w;
}

function auc(scores, ys) {
  const pos = scores.filter((_, i) => ys[i]), neg = scores.filter((_, i) => !ys[i]);
  let c = 0;
  for (const p of pos) for (const n of neg) c += p > n ? 1 : p === n ? 0.5 : 0;
  return c / (pos.length * neg.length);
}

// deterministic 80/20 split by lead id
const isTest = (l) => +l.lead_id.slice(1) % 5 === 0;
let w = [];
export const score = (l) => sig(featurise(l).reduce((s, v, j) => s + v * w[j], 0));
export const model = {};
/** (Re)train on the currently loaded leads. Call after reference data is loaded. */
export function trainModel() {
  w = train(leads.filter((l) => !isTest(l)));
  const test = leads.filter(isTest);
  Object.assign(model, {
    weights: Object.fromEntries(FEATURES.map((f, i) => [f, +w[i].toFixed(3)])),
    testAuc: +auc(test.map(score), test.map((l) => l.outcome === 'Activated')).toFixed(3),
    baseRate: +(leads.filter((l) => l.outcome === 'Activated').length / leads.length).toFixed(3),
  });
}
