// Smart KYC: OCR -> field extraction -> format/registry/cross-document rules -> decision.
// All decisions are rule-based. No document content is ever sent to the LLM.
import { gstinRegistry, udyamRegistry, TODAY } from './data.js';
import { ocr, sharpness } from './ocr.js';
import {
  validateGstin, normaliseGstin, normaliseUdyam, UDYAM_RE, STATE_CODES,
  maskGstin, maskUdyam, maskId, similarity, addrKey,
} from './ids.js';

export const SLOTS = {
  gst: { en: 'GST certificate', hi: 'GST प्रमाणपत्र' },
  udyam: { en: 'Udyam certificate', hi: 'उद्यम प्रमाणपत्र' },
  id: { en: 'Authorised signatory ID', hi: 'हस्ताक्षरकर्ता ID' },
  address: { en: 'Address proof (utility bill)', hi: 'पते का प्रमाण (बिल)' },
};
const ADDRESS_MAX_AGE_DAYS = 90;
const BLUR_MIN = 50;
const NAME_OK = 0.85;

// ---------- parsing ----------
function detectType(text) {
  if (/gst\s*registration/i.test(text) || /\bGSTIN\b/.test(text)) return 'gst';
  if (/udyam\s*registration|udyam reg/i.test(text)) return 'udyam';
  if (/signatory|designation/i.test(text)) return 'id';
  if (/electricity|utility|billed to|bill date/i.test(text)) return 'address';
  return 'unknown';
}

function lines(text) {
  return text.split('\n').map((l) => l.trim()).filter((l) => l && !/specimen|synthetic|hackathon|fictional|not a valid|format for/i.test(l));
}
function field(ls, label, { nextLine = true, stopAt } = {}) {
  const re = new RegExp(`^${label}[:\\s]*(.*)$`, 'i');
  for (let i = 0; i < ls.length; i++) {
    const m = ls[i].match(re);
    if (!m) continue;
    let v = m[1].trim();
    if (!v && nextLine && ls[i + 1] && !(stopAt && stopAt.test(ls[i + 1]))) v = ls[i + 1];
    return v || null;
  }
  return null;
}
const date = (s) => (s && /\d{4}-\d{2}-\d{2}/.test(s) ? s.match(/\d{4}-\d{2}-\d{2}/)[0] : null);

export function parse(type, text) {
  const ls = lines(text);
  const LBL = /^(gstin|legal name|trade name|constitution|address|place of business|date of|type of|udyam|enterprise|major|city|state|name|designation|for business|id no|valid|consumer|billed|supply|bill date|units|amount)/i;
  if (type === 'gst') {
    const gl = ls.find((l) => /^gstin/i.test(l));
    const rawG = gl ? gl.replace(/^gstin[:\s]*/i, '') : null;
    const a1 = field(ls, 'Address of princip\\w*', { nextLine: false }) || '';
    const a2 = field(ls, 'place of business', { nextLine: false }) || '';
    return {
      gstinRaw: rawG,
      gstin: normaliseGstin(rawG),
      legalName: field(ls, 'Legal name', { stopAt: LBL }),
      tradeName: field(ls, 'Trade name', { stopAt: LBL }),
      constitution: field(ls, 'Constitution', { stopAt: LBL }),
      address: (a1 + a2).trim() || null,
      dateOfLiability: date(field(ls, 'Date of liability')),
    };
  }
  if (type === 'udyam') {
    const raw = field(ls, 'Udyam reg\\.? number', { stopAt: LBL });
    return {
      udyamRaw: raw,
      udyamNumber: normaliseUdyam(raw),
      enterpriseName: field(ls, 'Enterprise name', { stopAt: LBL }),
      majorActivity: field(ls, 'Major activity', { stopAt: LBL }),
      city: field(ls, 'City', { stopAt: LBL }),
      state: field(ls, 'State', { stopAt: LBL }),
      registrationDate: date(field(ls, 'Date of registration')),
    };
  }
  if (type === 'id') {
    return {
      name: field(ls, 'Name', { stopAt: LBL }),
      designation: field(ls, 'Designation', { stopAt: LBL }),
      business: field(ls, 'For business', { stopAt: LBL }),
      idNumber: field(ls, 'ID no\\.?', { stopAt: LBL }),
      validTill: date(field(ls, 'Valid till')),
    };
  }
  if (type === 'address') {
    const i = ls.findIndex((l) => /^supply address/i.test(l));
    let addr = i >= 0 ? ls[i].replace(/^supply address[:\s]*/i, '') : '';
    for (let j = i + 1; i >= 0 && j < ls.length && !/^bill date/i.test(ls[j]); j++) addr += ls[j];
    return {
      consumerNo: field(ls, 'Consumer no\\.?', { stopAt: LBL }),
      billedTo: field(ls, 'Billed to', { stopAt: LBL }),
      address: addr || null,
      billDate: date(field(ls, 'Bill date')),
    };
  }
  return {};
}

// ---------- verification ----------
const days = (a, b) => Math.round((a - b) / 86400000);
const proprietorOf = (legal) => (legal && /\(prop/i.test(legal) ? legal.split('(')[0].trim() : null);
const AUTHORISED = /owner|proprietor|partner|director|authori[sz]ed signatory|managing/i;

/**
 * docs: { gst?: Buffer, udyam?: Buffer, id?: Buffer, address?: Buffer }
 * declared: optional { businessName } from the advisor/quote for cross-check
 */
export async function verifyKyc(docs, declared = {}) {
  const checks = [];
  const add = (doc, status, en, hi) => checks.push({ doc, status, en, hi: hi || en });
  const extracted = {};
  const docStatus = {};

  // 1. completeness + quality + OCR
  for (const slot of Object.keys(SLOTS)) {
    const buf = docs[slot];
    if (!buf) { add(slot, 'fail', `${SLOTS[slot].en} is missing — please upload it`, `${SLOTS[slot].hi} नहीं मिला — कृपया अपलोड करें`); continue; }
    const sharp = await sharpness(buf);
    if (sharp < BLUR_MIN) {
      add(slot, 'fail', `${SLOTS[slot].en} is too blurry to read — please upload a clearer photo or scan`, `${SLOTS[slot].hi} धुंधला है — कृपया साफ़ फ़ोटो अपलोड करें`);
      extracted[slot] = { unreadable: true, sharpness: Math.round(sharp) };
      continue;
    }
    const r = await ocr(buf);
    const type = detectType(r.text);
    if (type !== slot) {
      add(slot, 'fail', `Wrong document in "${SLOTS[slot].en}" (looks like ${type === 'unknown' ? 'an unrecognised document' : SLOTS[type].en})`, `गलत दस्तावेज़ अपलोड हुआ (${SLOTS[slot].hi} चाहिए)`);
      extracted[slot] = { wrongType: type };
      continue;
    }
    extracted[slot] = { ...parse(slot, r.text), ocrConfidence: Math.round(r.confidence), deskewAngle: r.deskewAngle, sharpness: Math.round(sharp) };
    if (r.deskewAngle) add(slot, 'pass', `${SLOTS[slot].en} was tilted; auto-straightened (${r.deskewAngle}°) and read`, `${SLOTS[slot].hi} टेढ़ा था; सीधा करके पढ़ा गया`);
  }

  const g = extracted.gst?.gstin !== undefined ? extracted.gst : null;
  const u = extracted.udyam?.enterpriseName !== undefined || extracted.udyam?.udyamRaw !== undefined ? extracted.udyam : null;
  const idd = extracted.id?.name !== undefined ? extracted.id : null;
  const ad = extracted.address?.billedTo !== undefined ? extracted.address : null;

  // 2. GST
  let reg = null;
  if (g) {
    const v = validateGstin(g.gstin);
    if (!g.gstin) add('gst', 'fail', 'GSTIN could not be read from the certificate', 'प्रमाणपत्र से GSTIN नहीं पढ़ा जा सका');
    else if (!v.ok) add('gst', 'fail', `GSTIN ${maskGstin(g.gstin)} fails the ${v.reason === 'checksum' ? 'checksum' : 'format'} check — the certificate may be altered or mistyped`, `GSTIN ${v.reason === 'checksum' ? 'चेकसम' : 'फ़ॉर्मेट'} जाँच में फेल`);
    else {
      add('gst', 'pass', `GSTIN ${maskGstin(g.gstin)} format and checksum valid`, `GSTIN फ़ॉर्मेट और चेकसम सही`);
      reg = gstinRegistry.get(g.gstin);
      if (!reg) add('gst', 'fail', `GSTIN ${maskGstin(g.gstin)} not found in the GST registry`, 'GSTIN रजिस्ट्री में नहीं मिला');
      else {
        if (reg.status !== 'Active') add('gst', 'fail', `GSTIN is ${reg.status} in the GST registry — an active GSTIN is required`, `GSTIN रजिस्ट्री में ${reg.status === 'Cancelled' ? 'रद्द' : 'निलंबित'} है`);
        else add('gst', 'pass', 'GSTIN is Active in the GST registry', 'GSTIN रजिस्ट्री में सक्रिय है');
        const ln = similarity(g.legalName, reg.legal_name), tn = similarity(g.tradeName, reg.trade_name);
        if (ln < NAME_OK || tn < NAME_OK) add('gst', 'fail', `Name on certificate ("${g.legalName}") does not match the registry ("${reg.legal_name}")`, 'प्रमाणपत्र का नाम रजिस्ट्री से मेल नहीं खाता');
        else add('gst', 'pass', 'Legal and trade name match the registry', 'नाम रजिस्ट्री से मेल खाता है');
        if (g.address && addrKey(g.address) !== addrKey(reg.principal_place_of_business) && similarity(g.address, reg.principal_place_of_business) < 0.9)
          add('gst', 'warn', 'Address on certificate differs from the registry', 'पता रजिस्ट्री से अलग है');
      }
      const st = STATE_CODES[g.gstin.slice(0, 2)];
      if (reg && st && st !== reg.state) add('gst', 'warn', `GSTIN state code (${st}) does not match registered state (${reg.state})`);
    }
  }

  // 3. Udyam
  if (u) {
    if (!u.udyamNumber) add('udyam', 'fail', 'Udyam registration number is missing or unreadable on the certificate', 'उद्यम नंबर प्रमाणपत्र पर नहीं है');
    else if (!UDYAM_RE.test(u.udyamNumber)) add('udyam', 'fail', 'Udyam number format is invalid', 'उद्यम नंबर का फ़ॉर्मेट गलत है');
    else {
      const ur = udyamRegistry.get(u.udyamNumber);
      if (!ur) add('udyam', 'fail', `Udyam ${maskUdyam(u.udyamNumber)} not found in the Udyam registry`, 'उद्यम नंबर रजिस्ट्री में नहीं मिला');
      else {
        add('udyam', 'pass', `Udyam ${maskUdyam(u.udyamNumber)} found in the registry`, 'उद्यम नंबर रजिस्ट्री में मिला');
        const issues = [];
        if (similarity(u.enterpriseName, ur.enterprise_name) < NAME_OK) issues.push(`name ("${ur.enterprise_name}")`);
        if (u.state && similarity(u.state, ur.state) < NAME_OK) issues.push(`state (registry: ${ur.state})`);
        if (u.city && similarity(u.city, ur.city) < NAME_OK) issues.push(`city (registry: ${ur.city})`);
        if (issues.length) add('udyam', 'fail', `Certificate does not match the Udyam registry: ${issues.join(', ')}`, 'प्रमाणपत्र उद्यम रजिस्ट्री से मेल नहीं खाता');
        else add('udyam', 'pass', 'Certificate details match the Udyam registry', 'विवरण रजिस्ट्री से मेल खाते हैं');
      }
    }
  }

  // 4. Cross-document business name
  const anchor = reg?.trade_name || g?.tradeName || u?.enterpriseName || declared.businessName;
  if (anchor) {
    const others = [['udyam', u?.enterpriseName], ['id', idd?.business], ['address', ad?.billedTo]];
    for (const [slot, nm] of others) {
      if (!nm) continue;
      if (similarity(nm, anchor) < NAME_OK) add(slot, 'fail', `Business name "${nm}" does not match "${anchor}"`, 'बिज़नेस का नाम बाकी दस्तावेज़ों से मेल नहीं खाता');
    }
  }

  // 5. Signatory
  if (idd) {
    if (!idd.name) add('id', 'fail', 'Signatory name could not be read', 'हस्ताक्षरकर्ता का नाम नहीं पढ़ा गया');
    if (idd.validTill && new Date(idd.validTill) < TODAY) add('id', 'fail', `Signatory ID expired on ${idd.validTill}`, 'ID की वैधता समाप्त हो चुकी है');
    else if (idd.validTill) add('id', 'pass', 'Signatory ID is within validity', 'ID वैध है');
    const prop = proprietorOf(reg?.legal_name || g?.legalName);
    const isProp = prop && similarity(prop, idd.name) >= NAME_OK;
    if (prop && !isProp && !AUTHORISED.test(idd.designation || ''))
      add('id', 'warn', `Signatory ${idd.name} (${idd.designation}) is not the proprietor (${prop}) — upload an authorisation letter`, 'हस्ताक्षरकर्ता मालिक नहीं है — अधिकार पत्र अपलोड करें');
    else if (!prop && !AUTHORISED.test(idd.designation || ''))
      add('id', 'warn', `Designation "${idd.designation}" is not an authorised signatory role — upload a board resolution / authorisation letter`, 'अधिकृत पद नहीं है — अधिकार पत्र अपलोड करें');
    else add('id', 'pass', isProp ? 'Signatory is the registered proprietor' : `Signatory role (${idd.designation}) is authorised`, 'हस्ताक्षरकर्ता अधिकृत है');
  }

  // 6. Address proof
  if (ad) {
    if (!ad.billDate) add('address', 'fail', 'Bill date could not be read', 'बिल की तारीख नहीं पढ़ी गई');
    else {
      const age = days(TODAY, new Date(ad.billDate));
      if (age > ADDRESS_MAX_AGE_DAYS) add('address', 'fail', `Address proof is ${age} days old (bill date ${ad.billDate}); it must be within ${ADDRESS_MAX_AGE_DAYS} days — upload a recent bill`, `पते का प्रमाण ${age} दिन पुराना है — ${ADDRESS_MAX_AGE_DAYS} दिन के अंदर का बिल अपलोड करें`);
      else if (age < 0) add('address', 'fail', 'Bill date is in the future', 'बिल की तारीख भविष्य की है');
      else add('address', 'pass', `Address proof is recent (${age} days old)`, `पते का प्रमाण नया है (${age} दिन)`);
    }
    const ref = reg?.principal_place_of_business || g?.address;
    if (ref && ad.address) {
      if (addrKey(ad.address) === addrKey(ref) || similarity(ad.address, ref) >= 0.85) add('address', 'pass', 'Supply address matches the GST principal place of business', 'पता GST पते से मेल खाता है');
      else add('address', 'warn', 'Supply address differs from the GST address — confirm installation address', 'पता GST पते से अलग है');
    }
  }

  // decision
  for (const slot of Object.keys(SLOTS)) {
    const cs = checks.filter((c) => c.doc === slot);
    docStatus[slot] = cs.some((c) => c.status === 'fail') ? 'fail' : cs.some((c) => c.status === 'warn') ? 'warn' : 'pass';
  }
  const decision = Object.values(docStatus).includes('fail') ? 'rejected' : Object.values(docStatus).includes('warn') ? 'action_needed' : 'verified';

  return {
    decision,
    docStatus,
    checks,
    // masked view of what was extracted: enough for the owner to confirm, nothing more
    summary: {
      businessName: reg?.trade_name || g?.tradeName || u?.enterpriseName || null,
      legalName: reg?.legal_name || g?.legalName || null,
      constitution: g?.constitution || reg?.constitution || null,
      gstin: maskGstin(g?.gstin),
      gstStatus: reg?.status || null,
      udyam: maskUdyam(u?.udyamNumber),
      signatory: idd ? `${idd.name} (${idd.designation})` : null,
      signatoryId: maskId(idd?.idNumber),
      address: reg?.principal_place_of_business || ad?.address || null,
      state: reg?.state || u?.state || null,
      city: u?.city || null,
    },
    ocr: Object.fromEntries(Object.entries(extracted).map(([k, v]) => [k, { confidence: v.ocrConfidence, sharpness: v.sharpness, deskewAngle: v.deskewAngle }])),
  };
}
