// Conversational advisor. Slot-filling state machine with an optional LLM.
// - Heuristic parser works offline (Hindi + English keywords).
// - If ANTHROPIC_API_KEY is set, the LLM extracts slots from free text and writes the "why" explanation.
// - The LLM never sees documents or IDs and never sets a price: prices come from rules.js.
// - Anti-hallucination: schema-constrained output, evidence quotes that must appear in the user's message,
//   range/catalogue/city checks, and a validator on the explanation. Anything that fails is dropped.
import { z } from 'zod';
import { businessTypes, cities, productById } from './data.js';
import { recommend, price, NEEDS, SEGMENTS } from './rules.js';
import { llmParse, llmEnabled, llmStats } from './llm.js';

const T = {
  en: {
    hello: 'Namaste! I am the Udyam AI advisor. Tell me about your business: what do you do, how many staff, how many locations and which city? (e.g. "Dental clinic in Pune, 8 staff, one location")',
    businessType: 'What kind of business do you run? (e.g. kirana store, clinic, CA firm, restaurant chain, textile unit)',
    employees: 'How many people work in the business, including you?',
    sites: 'How many locations / outlets do you have?',
    city: 'Which city is the business in?',
    hasGstin: 'Is the business registered for GST (do you have a GSTIN)?',
    needs: 'What do you need help with? Pick any, or say "just internet".',
    done: 'Here is my recommendation.',
    human: 'No problem, I have passed your details to our local Accel Business partner. They will call you within one working day.',
    unsure: "Sorry, I didn't catch that.",
  },
  hi: {
    hello: 'नमस्ते! मैं Udyam AI सलाहकार हूँ। अपने बिज़नेस के बारे में बताइए: क्या काम है, कितने लोग काम करते हैं, कितनी जगहें हैं और कौन सा शहर? (जैसे "पुणे में डेंटल क्लिनिक, 8 स्टाफ, एक जगह")',
    businessType: 'आपका बिज़नेस किस तरह का है? (जैसे किराना, क्लिनिक, CA फर्म, रेस्टोरेंट चेन, टेक्सटाइल यूनिट)',
    employees: 'आपके बिज़नेस में आपको मिलाकर कितने लोग काम करते हैं?',
    sites: 'आपकी कितनी दुकानें / ब्रांच / लोकेशन हैं?',
    city: 'बिज़नेस किस शहर में है?',
    hasGstin: 'क्या आपका बिज़नेस GST में रजिस्टर्ड है (GSTIN है)?',
    needs: 'आपको किन चीज़ों की ज़रूरत है? कोई भी चुनें, या "सिर्फ इंटरनेट" कहें।',
    done: 'यह रहा मेरा सुझाव।',
    human: 'कोई बात नहीं, आपकी जानकारी हमारे लोकल Accel Business पार्टनर को भेज दी गई है। वे एक कार्य-दिवस में कॉल करेंगे।',
    unsure: 'माफ़ कीजिए, मैं समझ नहीं पाया।',
  },
};

// quick-reply chips for each question
const CHIPS = {
  businessType: { en: ['Kirana store', 'Dental clinic', 'CA firm', 'Restaurant chain', 'Textile unit', 'Salon'], hi: ['किराना स्टोर', 'डेंटल क्लिनिक', 'CA फर्म', 'रेस्टोरेंट चेन', 'टेक्सटाइल यूनिट', 'सैलून'] },
  employees: { en: ['Just me', '2-5', '8', '15', '30'], hi: ['सिर्फ मैं', '2-5', '8', '15', '30'] },
  sites: { en: ['1', '2', '3', '5'], hi: ['1', '2', '3', '5'] },
  city: { en: ['Delhi', 'Mumbai', 'Pune', 'Jaipur', 'Lucknow', 'Indore'], hi: ['दिल्ली', 'मुंबई', 'पुणे', 'जयपुर', 'लखनऊ', 'इंदौर'] },
  hasGstin: { en: ['Yes', 'No'], hi: ['हाँ', 'नहीं'] },
};

const HI_TYPES = {
  'किराना': 'Kirana store', 'दुकान': 'Kirana store', 'क्लिनिक': 'Clinic', 'डेंटल': 'Dental clinic', 'दांत': 'Dental clinic',
  'फार्मेसी': 'Pharmacy', 'दवा': 'Pharmacy', 'मेडिकल': 'Pharmacy', 'सैलून': 'Salon', 'पार्लर': 'Salon', 'बेकरी': 'Bakery',
  'मिठाई': 'Sweet shop', 'कोचिंग': 'Coaching centre', 'वकील': 'Law office', 'CA': 'CA firm', 'सीए': 'CA firm',
  'रेस्टोरेंट': 'Restaurant chain', 'होटल': 'Budget hotel group', 'जिम': 'Gym chain', 'फैक्ट्री': 'Factory unit',
  'कारखाना': 'Factory unit', 'टेक्सटाइल': 'Textile unit', 'कपड़ा': 'Textile unit', 'बुटीक': 'Boutique', 'मोबाइल रिपेयर': 'Mobile repair shop',
  'प्रिंटिंग': 'Printing press', 'फर्नीचर': 'Furniture workshop', 'लैब': 'Diagnostic lab', 'स्टेशनरी': 'Stationery shop',
};
export const HI_CITIES = { 'दिल्ली': 'delhi', 'मुंबई': 'mumbai', 'पुणे': 'pune', 'जयपुर': 'jaipur', 'लखनऊ': 'lucknow', 'इंदौर': 'indore', 'बेंगलुरु': 'bengaluru', 'कोलकाता': 'kolkata', 'चेन्नई': 'chennai', 'हैदराबाद': 'hyderabad', 'अहमदाबाद': 'ahmedabad', 'लुधियाना': 'ludhiana', 'नागपुर': 'nagpur', 'सूरत': 'surat', 'पटना': 'patna', 'भोपाल': 'bhopal', 'कानपुर': 'kanpur', 'वडोदरा': 'vadodara' };
const EXTRA_TYPES = { kirana: 'Kirana store', dukaan: 'Retail shop', dukan: 'Retail shop', insurance: 'Insurance agency', clinic: 'Clinic', doctor: 'Clinic', restaurant: 'Restaurant', cafe: 'Restaurant', shop: 'Retail shop', store: 'Retail shop', factory: 'Factory unit', office: 'Office', school: 'Pre-school chain', hotel: 'Budget hotel group', gym: 'Gym chain', 'ca ': 'CA firm', lawyer: 'Law office', chemist: 'Pharmacy', medical: 'Pharmacy', parlour: 'Salon', parlor: 'Salon' };

const NEED_WORDS = {
  // \b word boundaries stop substring false positives ("sim" in "simple", "pos" in "possible", "iot" in "physiotherapy")
  internet: /internet|wi-?fi|broadband|fibre|fiber|इंटरनेट|नेट/i,
  wifi: /wi-?fi|guest (net|network)|वाई-?फाई/i,
  mobile: /\bsims?\b|mobile line|postpaid|phone line|सिम|मोबाइल/i,
  email: /e-?mail|office suite|ईमेल|मेल/i,
  backup: /backup|storage|बैकअप/i,
  security: /antivirus|security|virus|सुरक्षा|endpoint/i,
  calls: /\bcall(s|ing)?\b(?!\s+(me|us|back)\b)|telephony|\bivr\b|reception|कॉल|फ़ोन कॉल/i,
  pos: /\bpos\b|billing|\bbills?\b|invoice|बिलिंग|बिल/i,
  website: /website|domain|online presence|वेबसाइट/i,
  whatsapp: /whatsapp|व्हाट्सऐप|व्हाट्सएप/i,
  sms: /\bsms\b|मैसेज/i,
  cctv: /cctv|camera|कैमरा/i,
  failover: /failover|backup internet|uptime|downtime|बैकअप इंटरनेट/i,
  firewall: /firewall|फ़ायरवॉल/i,
  sdwan: /sd-?wan/i,
  staticip: /static ip/i,
  tollfree: /toll.?free|टोल/i,
  // machines being monitored, not a "billing machine"
  iot: /\biot\b|machine monitoring|monitor\w*\s+(\w+\s+){0,2}machines?\b|\bmachines?\s+(\w+\s+){0,2}monitor|मशीन/i,
  fleet: /fleet|vehicle|truck|delivery van|गाड़ी|वाहन/i,
};

function num(s) { const m = s.match(/(\d+)/); return m ? +m[1] : null; }

/** Offline slot extractor. `asking` = slot we just asked about (lets a bare "8" or "yes" fill it). */
export function heuristicExtract(text, asking) {
  const t = ` ${text.toLowerCase()} `;
  const out = {};
  // business type
  const known = Object.keys(businessTypes).sort((a, b) => b.length - a.length).find((k) => t.includes(k));
  if (known) out.businessType = known.replace(/\b\w/g, (c) => c.toUpperCase());
  else {
    const hi = Object.keys(HI_TYPES).find((k) => text.includes(k));
    const ex = Object.keys(EXTRA_TYPES).find((k) => t.includes(k));
    if (hi) out.businessType = HI_TYPES[hi];
    else if (ex) out.businessType = EXTRA_TYPES[ex];
  }
  // employees
  let m = t.match(/(\d+)\s*(\+\s*)?(staff|employees|employee|people|persons|workers|users|members|log|लोग|कर्मचारी|स्टाफ|आदमी)/);
  if (m) out.employees = +m[1];
  else if (/just me|only me|alone|अकेला|सिर्फ मैं|केवल मैं/.test(t)) out.employees = 1;
  // sites
  m = t.match(/(\d+)\s*(sites|site|outlets|outlet|branches|branch|stores|locations|location|shops|clinics|units|शाखा|ब्रांच|दुकानें|दुकान|जगह|लोकेशन)/);
  if (m) out.sites = +m[1];
  else if (/(one|single|1) (location|site|outlet|shop|branch)|एक (जगह|दुकान|ब्रांच)/.test(t)) out.sites = 1;
  // city: the one mentioned first ("currently in Indore, may open in Mumbai" -> Indore)
  let first = null;
  for (const k of Object.keys(cities)) { const mm = new RegExp(`\\b${k}\\b`).exec(t); if (mm && (!first || mm.index < first.i)) first = { c: k, i: mm.index }; }
  for (const [hk, ck] of Object.entries(HI_CITIES)) { const i = t.indexOf(hk); if (i >= 0 && (!first || i < first.i)) first = { c: ck, i }; }
  const c = first?.c;
  if (c && cities[c]) { out.city = cities[c].city; out.cityTier = cities[c].tier; }
  // gst
  const gstinRe = /\b\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]Z[0-9A-Z]\b/;
  if (gstinRe.test(text.toUpperCase())) out.hasGstin = true;
  else if (/(no|not|without|नहीं|नही)\s*(gst|जीएसटी)|(gst|जीएसटी)\s*(nahi|नहीं|नही|no\b)|unregistered|not registered/.test(t)) out.hasGstin = false;
  else if (/(have|with|registered|हाँ|है)\s*.{0,10}(gst|जीएसटी)|gst registered|gstin|(gst|जीएसटी).{0,6}(है|hai|yes)/.test(t)) out.hasGstin = true;
  // needs
  const needs = Object.entries(NEED_WORDS).filter(([, re]) => re.test(text)).map(([k]) => k);
  if (needs.length) out.needs = needs;
  if (/wireless|no wiring|quick install|airfiber|5g/.test(t)) out.wantsWireless = true;
  out.cameras = (t.match(/(\d+)\s*(cameras|camera|कैमरे)/) || [])[1] ? +t.match(/(\d+)\s*(cameras|camera|कैमरे)/)[1] : undefined;
  out.machines = (t.match(/(\d+)\s*(machines|मशीन)/) || [])[1] ? +t.match(/(\d+)\s*(machines|मशीन)/)[1] : undefined;
  out.lines = (t.match(/(\d+)\s*(sims|sim|lines|सिम)/) || [])[1] ? +t.match(/(\d+)\s*(sims|sim|lines|सिम)/)[1] : undefined;
  const veh = t.match(/(\d+)\s*(delivery\s+)?(vehicles?|vans?|trucks?|bikes?|tempos?|गाड़ियाँ|गाड़ियां|गाड़ी|वाहन)/);
  out.vehicles = veh ? +veh[1] : undefined;

  // bare answers to the question we just asked
  const yes = /^\s*(yes|y|haan|han|ha|yes we do|ji|sure|yeah)\b/i.test(text) || /^\s*(हाँ|हां|जी|है)/.test(text);
  const no = /^\s*(no|n|nahi|nahin|na|nope)\b/i.test(text) || /^\s*(नहीं|नही|ना)/.test(text);
  if (asking === 'hasGstin' && out.hasGstin === undefined && (yes || no)) out.hasGstin = yes;
  if (asking === 'employees' && out.employees === undefined) {
    const n = num(text); if (n) out.employees = n; else if (/just me|सिर्फ मैं/.test(t)) out.employees = 1;
  }
  if (asking === 'sites' && out.sites === undefined) { const n = num(text); if (n) out.sites = n; else if (/one|एक/.test(t)) out.sites = 1; }
  if (asking === 'businessType' && !out.businessType && text.trim().length > 2 && !/\d/.test(text)) out.businessType = text.trim().slice(0, 40);
  if (asking === 'city' && !out.city && text.trim().length > 2) { out.city = text.trim().slice(0, 30); out.cityTier = 2; out.cityUnknown = true; }
  if (asking === 'needs' && /just internet|only internet|सिर्फ इंटरनेट|bas internet/i.test(text)) out.needs = ['internet'];
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out;
}

// ---------------- LLM extraction (grounded) ----------------
const NEED_KEYS = Object.keys(NEEDS);
const FIELDS = ['businessType', 'employees', 'sites', 'city', 'hasGstin', 'needs', 'cameras', 'machines', 'lines', 'vehicles', 'wantsHuman'];
// Types only; closed lists and integer/range rules are enforced per field in groundExtraction(), so one bad
// value is dropped on its own instead of failing the whole reply.
const int = () => z.number().nullable();
const ExtractSchema = z.object({
  businessType: z.string().nullable().describe('Short English label, e.g. "Dental clinic", "Kirana store". null if not stated.'),
  employees: int().describe('Total people working incl. owner. null if not stated.'),
  sites: int().describe('Number of locations/outlets/branches. null if not stated.'),
  city: z.string().nullable().describe('City name in English. null if not stated.'),
  hasGstin: z.boolean().nullable().describe('true/false only if the message says so. null otherwise.'),
  needs: z.array(z.string()).describe(`Only needs the owner explicitly mentions, using these keys: ${NEED_KEYS.join(', ')}. [] if none.`),
  cameras: int(), machines: int(), lines: int(), vehicles: int(),
  wantsHuman: z.boolean().describe('true only if they ask to talk to a person / callback.'),
  evidence: z.object(Object.fromEntries(FIELDS.map((f) => [f, z.string().nullable()])))
    .describe('For every non-null field above: the exact words copied from the message that state it. null for null fields.'),
});

const EXTRACT_SYSTEM = `You read one chat message from a small-business owner in India (English, Hindi, or Hinglish) and fill a form.

Rules:
- Fill a field ONLY if the message states it. If unsure, use null. Never guess, never use typical values.
- For every field you fill, copy into "evidence" the exact words from the message that state it (same script, same spelling).
- A bare answer like "8", "haan", "no" answers the question the assistant just asked (given below) — use the whole message as evidence.
- employees counts people working, including the owner ("just me" = 1). sites counts locations.
- needs: only items the owner asks for. Do not add needs because the business type usually wants them.
- Never output prices, plan names or product names.

Examples
Message: "pune mein dental clinic hai, 8 log kaam karte hain"
→ businessType "Dental clinic" (evidence "dental clinic"), employees 8 ("8 log"), city "Pune" ("pune"), all else null, needs [].
Message: "हमारी 3 दुकानें हैं जयपुर में, बिलिंग और कैमरा चाहिए"
→ sites 3 ("3 दुकानें"), city "Jaipur" ("जयपुर"), needs ["pos","cctv"] (evidence "बिलिंग और कैमरा"), businessType null, employees null.
Message: "yes" (assistant asked: hasGstin)
→ hasGstin true (evidence "yes"), all else null.
Message: "We are a CA firm" (assistant asked: businessType)
→ businessType "CA firm" ("CA firm"), employees null (not stated), sites null.
Message: "can someone call me"
→ wantsHuman true ("someone call me"), all else null.`;

const norm = (x) => String(x || '').toLowerCase().replace(/\s+/g, ' ').trim();
// For evidence matching: also ignore punctuation (keeping letters, digits and Devanagari vowel signs) and read Hindi digits.
const DEVA_DIGITS = '०१२३४५६७८९';
const loose = (x) => norm(String(x || '').replace(/[०-९]/g, (d) => DEVA_DIGITS.indexOf(d)).replace(/[^\p{L}\p{N}\p{M}\s]/gu, ' '));
const NUM_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, ek: 1, do: 2, teen: 3, char: 4, paanch: 5, 'एक': 1, 'दो': 2, 'तीन': 3, 'चार': 4, 'पांच': 5, 'पाँच': 5 };
const numbersIn = (q) => [...(q.match(/\d+/g) || []).map(Number), ...Object.entries(NUM_WORDS).filter(([w]) => new RegExp(`(^|\\s)${w}(\\s|$)`).test(q)).map(([, n]) => n)];
const RANGES = { employees: [1, 5000], sites: [1, 500], cameras: [1, 500], machines: [1, 1000], lines: [1, 1000], vehicles: [1, 1000] };

/** Keep only values that are backed by the user's own words and pass range/data checks. */
export function groundExtraction(ai, text, asking) {
  const msg = loose(text);
  const out = {};
  const drop = () => { llmStats.droppedFields++; };
  for (const f of FIELDS) {
    const v = ai[f];
    // hasGstin:false is real information ("no GST"); only wantsHuman:false means "nothing to report"
    if (v === null || v === undefined || (f === 'wantsHuman' && !v) || (Array.isArray(v) && !v.length)) continue;
    const q = loose(ai.evidence?.[f]);
    // 1) evidence must be words actually present in the message
    if (!q || !msg.includes(q)) { drop(); continue; }
    // 2) per-field checks
    if (f in RANGES) {
      const [lo, hi] = RANGES[f];
      const nums = numbersIn(q);
      if (!Number.isInteger(v) || v < lo || v > hi) { drop(); continue; }
      if (nums.length && !nums.includes(v)) { drop(); continue; } // number must match the one quoted
      if (!nums.length && !(f === 'employees' && v === 1 && /me|मैं|akela|अकेला|alone|myself/.test(q))) { drop(); continue; }
    }
    if (f === 'city') {
      const known = cities[norm(v)];
      if (known) { out.city = known.city; out.cityTier = known.tier; }
      else if (asking === 'city') { out.city = String(v).slice(0, 30); out.cityTier = 2; out.cityUnknown = true; }
      else drop();
      continue;
    }
    if (f === 'needs') {
      const ok = [...new Set(v.filter((k) => NEED_KEYS.includes(k)))];
      if (ok.length < v.length) drop();
      if (ok.length) out.needs = ok;
      continue;
    }
    if (f === 'businessType') {
      const label = String(v).trim().slice(0, 40);
      if (!label || /^\d+$/.test(label)) { drop(); continue; }
      out.businessType = label;
      continue;
    }
    out[f] = v;
  }
  return out;
}

/** Raw model output, before any checks (exported for the eval script). */
export function llmExtractRaw(text, asking, profile = {}) {
  return llmParse({
    system: EXTRACT_SYSTEM,
    user: `Assistant just asked about: ${asking || 'general description'}\nAlready known (do not repeat unless restated): ${JSON.stringify(profile)}\n\nMessage: ${text}`,
    schema: ExtractSchema,
    effort: 'low',
  });
}

async function llmExtract(text, asking, profile) {
  return groundExtraction(await llmExtractRaw(text, asking, profile), text, asking);
}

// Checked LLM values win on conflict: each one is tied to words the owner actually wrote, and the model reads
// context the keyword parser can't ("my brother's factory has 40 workers but I work alone" -> 1).
// The keyword parser fills whatever the model left empty. A known city always beats an unrecognised one.
export function mergeExtractions(heur, ai) {
  const out = { ...heur };
  for (const [k, v] of Object.entries(ai)) {
    if (k === 'needs') out.needs = [...new Set([...(heur.needs || []), ...v])];
    else if (k === 'city' || k === 'cityTier' || k === 'cityUnknown') continue;
    else out[k] = v;
  }
  if (ai.city && (!heur.city || heur.cityUnknown || !ai.cityUnknown)) {
    out.city = ai.city; out.cityTier = ai.cityTier;
    if (ai.cityUnknown) out.cityUnknown = true; else delete out.cityUnknown;
  }
  return out;
}

const SEG_HI = { micro: 'माइक्रो रिटेल और सर्विस', prof: 'प्रोफेशनल ऑफिस', multi: 'मल्टी-साइट बिज़नेस', mfg: 'छोटे मैन्युफैक्चरर' };

const ORDER = ['businessType', 'employees', 'sites', 'city', 'hasGstin', 'needs'];

// Explicit requests for a person only. Bare words like "person" or "agent" are not enough:
// "15 persons work here" or "I am an insurance agent" must not end the chat.
export const HUMAN_RE = /\b(talk|speak|connect)\s+(me\s+)?(to|with)\s+(a\s+|an\s+|the\s+|your\s+)?(human|person|someone|somebody|agent|executive|sales\s*person|representative)\b|\bcall\s+me\b|\bcall\s*back\b|\bsales\s*person\b|\breal\s+person\b|कॉल\s*कर(ो|ें|े|िए)|इंसान\s+से|किसी\s+से\s+बात|व्यक्ति\s+से\s+बात/i;

/**
 * Advance a chat session. session: { lang, profile, asking, askedNeeds, done }
 * Returns { reply, chips, needChips?, recommendation?, session }
 */
export async function chatTurn(session, text) {
  const lang = session.lang === 'hi' ? 'hi' : 'en';
  const s = { profile: {}, asking: null, ...session, lang };
  if (!text) {
    s.asking = 'intro';
    return { reply: T[lang].hello, chips: [], session: s };
  }
  if (HUMAN_RE.test(text)) {
    s.handoff = true;
    return { reply: T[lang].human, chips: [], session: s, handoff: true };
  }

  let found = heuristicExtract(text, s.asking);
  if (llmEnabled()) {
    try {
      const ai = await llmExtract(text, s.asking, s.profile);
      if (ai.wantsHuman) { s.handoff = true; return { reply: T[lang].human, chips: [], session: s, handoff: true }; }
      delete ai.wantsHuman;
      found = mergeExtractions(found, ai);
    } catch (e) { console.warn('[advisor] LLM extract failed, using heuristics:', e.message); }
  }
  if (found.needs) found.needs = [...new Set([...(s.profile.needs || []), ...found.needs])];
  if (s.asking === 'needs') s.askedNeeds = true;
  s.profile = { ...s.profile, ...found };
  // If the owner gave multiple sites we can skip asking.
  const missing = ORDER.find((k) => {
    if (k === 'needs') return !s.askedNeeds && !(s.profile.needs?.length);
    if (k === 'sites' && s.profile.sites === undefined && /chain|group/i.test(s.profile.businessType || '')) return true;
    if (k === 'sites') return s.profile.sites === undefined;
    return s.profile[k] === undefined;
  });

  if (missing) {
    const progressed = Object.keys(found).length > 0;
    s.asking = missing;
    const prefix = !progressed && s.asking === missing && session.asking === missing ? T[lang].unsure + ' ' : '';
    if (missing === 'needs') {
      return {
        reply: prefix + T[lang].needs,
        chips: [],
        needChips: ['internet', 'email', 'calls', 'pos', 'website', 'whatsapp', 'cctv', 'backup', 'security', 'mobile', 'iot', 'failover'].map((k) => ({ key: k, label: NEEDS[k][lang] })),
        session: s,
      };
    }
    return { reply: prefix + T[lang][missing], chips: CHIPS[missing]?.[lang] || [], session: s };
  }

  // All slots filled -> recommend via rules engine.
  s.asking = null;
  s.done = true;
  const rec = recommend(s.profile);
  const quote = price(rec.items);
  const why = await explain(rec, quote, lang);
  return { reply: T[lang].done, chips: [], recommendation: { ...rec, quote, why }, session: s };
}

/** Plain-language "why". LLM-written if available (validated to contain no prices), else template. */
export async function explain(rec, quote, lang) {
  const p = rec.profile;
  const base = rec.items.filter((i) => i.kind !== 'optional').map((i) => i.need);
  const tmpl = lang === 'hi'
    ? `आपका ${p.businessType || 'बिज़नेस'} (${p.employees} लोग, ${p.sites} लोकेशन) "${SEG_HI[rec.segment]}" श्रेणी में आता है, इसलिए ${rec.bundleNameHi} सबसे सही है। इसमें ${base.map((n) => NEEDS[n].hi).join(', ')} शामिल हैं — ${rec.segment === 'prof' ? 'भरोसेमंद इंटरनेट, हर स्टाफ के लिए ईमेल और डेटा सुरक्षा' : rec.segment === 'micro' ? 'UPI/बिलिंग के लिए स्थिर इंटरनेट और आसान ऑनलाइन मौजूदगी' : rec.segment === 'multi' ? 'हर ब्रांच पर इंटरनेट, बैकअप और एक ही बिल' : 'समर्पित बैंडविड्थ और मशीनों की निगरानी'}।${rec.excluded.length ? ' कुछ चीज़ें अभी नहीं जोड़ी गईं: ' + rec.excluded.map((e) => e.reason.hi).join('; ') + '।' : ''}`
    : `Your ${p.businessType || 'business'} (${p.employees} staff, ${p.sites} site${p.sites > 1 ? 's' : ''}) fits our "${SEGMENTS[rec.segment]}" segment, so ${rec.bundleName} is the best fit. It covers ${base.map((n) => NEEDS[n].en.toLowerCase()).join(', ')} — ${rec.segment === 'prof' ? 'reliable internet, a work email for every staff member and protection for your data' : rec.segment === 'micro' ? 'steady internet for UPI and billing, plus a simple online presence' : rec.segment === 'multi' ? 'internet with automatic backup at every outlet, on one bill' : 'dedicated bandwidth plus monitoring for your machines'}.${rec.excluded.length ? ' Not included: ' + rec.excluded.map((e) => e.reason.en).join('; ') + '.' : ''}`;
  if (!llmEnabled()) return tmpl;
  try {
    const included = rec.items.filter((i) => i.selected);
    const facts = {
      business: { type: p.businessType, staff: p.employees, sites: p.sites, city: p.city, gstRegistered: p.hasGstin },
      segment: SEGMENTS[rec.segment],
      bundle: rec.bundleName,
      included: included.map((i) => ({ product: productById[i.productId]?.name, covers: NEEDS[i.need]?.en, qty: i.qty })),
      notIncluded: rec.excluded.map((e) => e.reason.en),
    };
    const { explanation } = await llmParse({
      system: `You explain a telecom bundle recommendation to a small Indian business owner in ${lang === 'hi' ? 'simple Hindi written in Devanagari' : 'plain, simple English'}.
Use ONLY the facts in the JSON you are given. Write at most 3 short sentences.
Say why the included items fit this business, and briefly mention what is not included and why (if anything).
Do not mention any price, rupee amount, percentage, discount, offer, "free", guarantee or speed number.
Do not name any product, plan or feature that is not in "included". Do not promise installation dates.`,
      user: JSON.stringify(facts),
      schema: z.object({ explanation: z.string() }),
      effort: 'medium',
    });
    const problem = checkExplanation(explanation, { lang, profile: p, included });
    if (problem) { llmStats.rejectedExplanations++; console.warn('[advisor] LLM explanation rejected:', problem); return tmpl; }
    return explanation.trim();
  } catch (e) {
    console.warn('[advisor] LLM explanation failed, using template:', e.message);
    return tmpl;
  }
}

/** Returns a reason string if the explanation could mislead the customer, else null. */
export function checkExplanation(text, { lang, profile, included }) {
  const t = String(text || '').trim();
  if (!t) return 'empty';
  if (t.length > 700) return 'too long';
  if (/₹|\brs\.?\s?\d|\binr\b|rupee|रुपय|रुपए|%|discount|offer|\bfree\b|guarantee|मुफ़्त|मुफ्त|छूट|गारंटी|mbps|gbps/i.test(t)) return 'mentions price/offer/guarantee';
  // every number must be one we gave it (staff, sites, quantities, or part of an included product's name)
  const allowed = new Set([profile.employees, profile.sites, ...included.map((i) => i.qty)].filter(Number.isFinite).map(String));
  let rest = t.toLowerCase();
  for (const i of included) { const nm = productById[i.productId]?.name?.toLowerCase(); if (nm) rest = rest.split(nm).join(' '); }
  const stray = (rest.match(/\d+/g) || []).find((n) => !allowed.has(n));
  if (stray) return `unexpected number ${stray}`;
  // no product names outside the bundle
  const inBundle = new Set(included.map((i) => i.productId));
  const foreign = Object.values(productById).find((pr) => !inBundle.has(pr.id) && t.toLowerCase().includes(pr.name.toLowerCase()));
  if (foreign) return `mentions product not in bundle: ${foreign.name}`;
  // right language
  const deva = (t.match(/[\u0900-\u097F]/g) || []).length, latin = (t.match(/[a-z]/gi) || []).length;
  if (lang === 'hi' && deva < latin) return 'not in Hindi';
  if (lang === 'en' && deva > 0) return 'not in English';
  return null;
}
