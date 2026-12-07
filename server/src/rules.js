// Rules engine: the ONLY place that decides eligibility, bundle contents and price.
// The LLM never sets prices; it only explains the output of this module.
import { productById, TODAY } from './data.js';

export const SEGMENTS = {
  micro: 'Micro retail & services',
  prof: 'Professional offices',
  multi: 'Small multi-site businesses',
  mfg: 'Small manufacturers',
};
export const SEGMENT_KEY = Object.fromEntries(Object.entries(SEGMENTS).map(([k, v]) => [v, k]));

export const BUNDLES = {
  prof: { name: 'Professional Plus', nameHi: 'प्रोफेशनल प्लस', base: ['internet', 'email', 'backup', 'security'] },
  micro: { name: 'Smart Retail', nameHi: 'स्मार्ट रिटेल', base: ['internet', 'mobile', 'pos', 'website'] },
  multi: { name: 'Multi-Site Connect', nameHi: 'मल्टी-साइट कनेक्ट', base: ['internet', 'failover', 'pos'] },
  mfg: { name: 'Industrial Connect', nameHi: 'इंडस्ट्रियल कनेक्ट', base: ['internet', 'iot', 'security'] },
};

// Every "need" the advisor can capture, with a label for the UI.
export const NEEDS = {
  internet: { en: 'Internet', hi: 'इंटरनेट' },
  mobile: { en: 'Business mobile lines', hi: 'बिज़नेस मोबाइल लाइन' },
  email: { en: 'Cloud email & office', hi: 'क्लाउड ईमेल' },
  backup: { en: 'Cloud backup', hi: 'क्लाउड बैकअप' },
  security: { en: 'Device security', hi: 'डिवाइस सुरक्षा' },
  calls: { en: 'Call handling (cloud telephony)', hi: 'कॉल हैंडलिंग' },
  pos: { en: 'POS & billing', hi: 'POS और बिलिंग' },
  website: { en: 'Website + domain', hi: 'वेबसाइट' },
  whatsapp: { en: 'WhatsApp Business API', hi: 'व्हाट्सऐप बिज़नेस' },
  sms: { en: 'Business SMS', hi: 'बिज़नेस SMS' },
  cctv: { en: 'Cloud CCTV', hi: 'क्लाउड CCTV' },
  wifi: { en: 'Guest Wi-Fi', hi: 'गेस्ट वाई-फाई' },
  failover: { en: 'Backup 4G/5G failover', hi: 'बैकअप इंटरनेट' },
  firewall: { en: 'Managed firewall', hi: 'फ़ायरवॉल' },
  sdwan: { en: 'Managed SD-WAN', hi: 'SD-WAN' },
  staticip: { en: 'Static IP', hi: 'स्टैटिक IP' },
  tollfree: { en: 'Toll-free number', hi: 'टोल-फ्री नंबर' },
  iot: { en: 'Machine monitoring', hi: 'मशीन मॉनिटरिंग' },
  fleet: { en: 'Fleet tracking', hi: 'वाहन ट्रैकिंग' },
};

// Optional add-ons offered (switched off) per segment, in addition to whatever the owner asked for.
const SUGGESTED = {
  prof: ['calls', 'mobile', 'failover', 'website', 'wifi', 'staticip', 'whatsapp'],
  micro: ['whatsapp', 'cctv', 'wifi', 'sms', 'backup'],
  multi: ['cctv', 'email', 'whatsapp', 'sdwan', 'firewall', 'wifi', 'mobile'],
  mfg: ['email', 'firewall', 'backup', 'cctv', 'fleet', 'mobile', 'failover'],
};

export function inferSegment({ segment, businessType, sites = 1 }) {
  if (segment && SEGMENTS[segment]) return segment;
  const t = (businessType || '').toLowerCase();
  if (/(unit|factory|workshop|press|manufactur|moulding|processing|textile|फैक्ट्री|कारखाना)/.test(t)) return 'mfg';
  if (sites >= 3 || /chain|group/.test(t)) return 'multi';
  if (/(clinic|ca firm|law|legal|lab|coaching|architect|insurance|real estate|travel|office|consult|physio|dental|school)/.test(t)) return 'prof';
  return 'micro';
}

function connectivityProduct(p) {
  if (p.segment === 'mfg') {
    if (p.employees >= 50) return 'P06';
    if (p.employees >= 10) return 'P05';
  }
  if (p.segment === 'micro') return p.wantsWireless ? 'P04' : 'P01';
  if (p.employees >= 40 && p.cityTier === 1 && p.segment !== 'multi') return 'P03';
  return 'P02';
}

// need -> [productId, quantity]
function lineFor(need, p) {
  const staff = Math.max(1, p.employees || 1);
  const sites = Math.max(1, p.sites || 1);
  switch (need) {
    case 'internet': return [connectivityProduct(p), sites];
    case 'mobile': return [p.segment === 'micro' ? 'P07' : 'P08', p.lines || 1];
    case 'email': return ['P16', staff];
    case 'backup': return ['P17', 1];
    case 'security': return ['P20', p.devices || staff];
    case 'calls': return ['P12', p.channels || 1];
    case 'pos': return ['P19', p.counters || sites];
    case 'website': return ['P18', 1];
    case 'whatsapp': return ['P15', 1];
    case 'sms': return ['P14', 1];
    case 'cctv': return ['P23', p.cameras || 2 * sites];
    case 'wifi': return ['P22', sites];
    case 'failover': return ['P09', sites];
    case 'firewall': return ['P21', sites];
    case 'sdwan': return ['P10', sites];
    case 'staticip': return ['P11', 1];
    case 'tollfree': return ['P13', 1];
    case 'iot': return ['P24', p.machines || 10];
    case 'fleet': return ['P25', p.vehicles || 5];
    default: return null;
  }
}

/** Returns null if eligible, else {en, hi} reason. `selectedIds` = other products in the bundle. */
export function checkEligibility(pr, p, selectedIds = []) {
  if (!pr.tiers.includes(p.cityTier || 2))
    return { en: `${pr.name} is not available in Tier ${p.cityTier} cities yet`, hi: `${pr.name} अभी टियर ${p.cityTier} शहरों में उपलब्ध नहीं है` };
  if ((p.employees || 1) < pr.minEmployees)
    return { en: `${pr.name} needs at least ${pr.minEmployees} employees`, hi: `${pr.name} के लिए कम से कम ${pr.minEmployees} कर्मचारी चाहिए` };
  if ((p.sites || 1) < pr.minSites)
    return { en: `${pr.name} needs ${pr.minSites}+ sites`, hi: `${pr.name} के लिए ${pr.minSites}+ लोकेशन चाहिए` };
  if (pr.requiresGstin && !p.hasGstin)
    return { en: `${pr.name} needs a valid, active GSTIN`, hi: `${pr.name} के लिए सक्रिय GSTIN ज़रूरी है` };
  if (pr.requiresOneOf.length && !pr.requiresOneOf.some((id) => selectedIds.includes(id)))
    return { en: `${pr.name} needs a broadband or leased-line connection in the same bundle`, hi: `${pr.name} के लिए उसी बंडल में ब्रॉडबैंड/लीज़्ड लाइन चाहिए` };
  return null;
}

/**
 * Build the recommendation for a business profile.
 * profile: { businessType, segment?, employees, sites, cityTier, hasGstin, needs:[], lines?, cameras?, machines? ... }
 */
export function recommend(profileIn) {
  const p = { employees: 1, sites: 1, cityTier: 2, hasGstin: false, needs: [], ...profileIn };
  p.segment = inferSegment(p);
  const bundle = BUNDLES[p.segment];

  const base = [...bundle.base];
  const requested = (p.needs || []).filter((n) => NEEDS[n] && !base.includes(n));
  const suggested = SUGGESTED[p.segment].filter((n) => !base.includes(n) && !requested.includes(n));

  const items = [];
  const excluded = [];
  const add = (need, kind) => {
    const l = lineFor(need, p);
    if (!l) return;
    let [id, qty] = l;
    if (items.some((i) => i.productId === id)) return;
    items.push({ need, productId: id, qty, kind, selected: kind !== 'optional' });
  };
  base.forEach((n) => add(n, 'base'));
  requested.forEach((n) => add(n, 'requested'));
  suggested.forEach((n) => add(n, 'optional'));

  // Eligibility pass (connectivity-first so dependencies resolve).
  const connIds = items.filter((i) => i.need === 'internet').map((i) => i.productId);
  const final = [];
  for (const it of items) {
    const pr = productById[it.productId];
    // fall back to a cheaper connectivity product if the first choice is ineligible
    let reason = checkEligibility(pr, p, connIds);
    if (reason && it.need === 'internet') {
      for (const alt of ['P02', 'P01', 'P04']) {
        if (!checkEligibility(productById[alt], p, [])) { it.productId = alt; connIds[0] = alt; reason = null; break; }
      }
    }
    if (reason) {
      if (it.kind !== 'optional') excluded.push({ need: it.need, productId: it.productId, name: pr.name, reason });
      continue;
    }
    final.push(it);
  }
  return { profile: p, segment: p.segment, segmentName: SEGMENTS[p.segment], bundleName: bundle.name, bundleNameHi: bundle.nameHi, items: final, excluded };
}

/** Prices a set of selected items. Launch price = catalogue price_min (before GST). */
export function price(items) {
  const lines = items
    .filter((i) => i.selected)
    .map((i) => {
      const pr = productById[i.productId];
      return {
        productId: pr.id,
        name: pr.name,
        unit: pr.unit,
        qty: i.qty,
        unitPrice: pr.priceMin,
        monthly: pr.priceMin * i.qty,
        setup: pr.setup * i.qty,
        contract: pr.minContract,
        installDays: pr.installDays,
        kind: i.kind,
      };
    });
  const monthly = lines.reduce((s, l) => s + l.monthly, 0);
  const setup = lines.reduce((s, l) => s + l.setup, 0);
  const contract = Math.max(12, ...lines.map((l) => l.contract));
  const gst = Math.round(monthly * 0.18);
  const installDays = Math.max(0, ...lines.map((l) => l.installDays));
  return { lines, monthly, setup, gst, monthlyWithGst: monthly + gst, contract, installDays };
}

/** Re-validates an owner-edited quote (toggles / quantities) against all rules. */
export function validateSelection(profile, items) {
  const p = { ...profile, segment: inferSegment(profile) };
  const selectedIds = items.filter((i) => i.selected).map((i) => i.productId);
  const errors = [];
  for (const it of items.filter((i) => i.selected)) {
    const pr = productById[it.productId];
    if (!pr) { errors.push({ productId: it.productId, reason: { en: 'Unknown product', hi: 'अज्ञात प्रोडक्ट' } }); continue; }
    if (!(Number.isInteger(it.qty) && it.qty >= 1 && it.qty <= 200)) errors.push({ productId: pr.id, reason: { en: 'Quantity must be 1-200', hi: 'मात्रा 1-200 होनी चाहिए' } });
    const r = checkEligibility(pr, p, selectedIds.filter((x) => x !== pr.id));
    if (r) errors.push({ productId: pr.id, reason: r });
  }
  if (!selectedIds.some((id) => ['P01', 'P02', 'P03', 'P04', 'P05', 'P06'].includes(id)))
    errors.push({ productId: null, reason: { en: 'A bundle needs one connectivity product', hi: 'बंडल में एक इंटरनेट कनेक्शन ज़रूरी है' } });
  return errors;
}

export function addDays(d, n) { const x = new Date(d); x.setUTCDate(x.getUTCDate() + n); return x; }
export { TODAY };
