// Advisor accuracy / hallucination eval.
//
//   npm run eval:advisor            (from udyam-ai/udyam-ai)
//
// Without ANTHROPIC_API_KEY: scores the offline keyword parser only (free).
// With a key: also calls the LLM once per case (Haiku 5.5: well under US$0.05 for the whole set)
// and compares four things on the same labelled messages:
//   heuristic   - offline keyword parser
//   llm raw     - what the model returned, before any checks
//   llm checked - after groundExtraction() (evidence + range + data checks)
//   final       - what the app actually uses (keyword parser merged with checked LLM output)
//
// "invented" = a field filled in when the message never stated it (the hallucination we care about).

const { initStore, mongoDb, closeStore } = await import('../src/store.js');
const { loadReferenceData } = await import('../src/data.js');
if (process.env.MONGODB_URI) { await initStore(); await loadReferenceData(mongoDb()); }
const { heuristicExtract, llmExtractRaw, groundExtraction, mergeExtractions, explain, HUMAN_RE } = await import('../src/advisor.js');
const { recommend, price } = await import('../src/rules.js');
const { llmEnabled, llmStats } = await import('../src/llm.js');

// expect: only the fields the message really states. needsOk = extra needs that are also acceptable.
const CASES = [
  { text: 'Dental clinic in Pune, 8 staff, one location', expect: { businessType: /dental/i, employees: 8, sites: 1, city: 'Pune' } },
  { text: 'nagpur mein physiotherapy clinic hai, 5 log kaam karte hain', expect: { businessType: /physio|clinic/i, employees: 5, city: 'Nagpur' } },
  { text: 'लखनऊ में हमारी 2 बेकरी हैं, 12 कर्मचारी', expect: { businessType: /baker/i, sites: 2, employees: 12, city: 'Lucknow' } },
  { text: 'restaurant chain, 4 outlets, Delhi, around 60 staff', expect: { businessType: /restaurant/i, sites: 4, city: 'Delhi', employees: 60 } },
  { text: 'factory in Ludhiana, 25 machines need monitoring', expect: { businessType: /factory|manufactur/i, machines: 25, city: 'Ludhiana', needs: ['iot'] } },
  { text: 'CCTV for 6 cameras across our 3 shops in Surat', expect: { businessType: /shop|retail/i, cameras: 6, sites: 3, city: 'Surat', needs: ['cctv'] }, needsOk: ['internet'] },
  { text: 'we are a CA firm with 15 people', expect: { businessType: /CA|chartered|account/i, employees: 15 } },
  { text: 'need wifi for customers and a billing machine', expect: { needs: ['wifi', 'pos'] }, needsOk: ['internet'] },
  { text: 'हमें वेबसाइट और व्हाट्सऐप चाहिए', asking: 'needs', expect: { needs: ['website', 'whatsapp'] } },
  { text: '2 delivery vans, need tracking', expect: { vehicles: 2, needs: ['fleet'] } },
  { text: 'how much for 10 sims?', expect: { lines: 10, needs: ['mobile'] } },
  { text: 'We have GST, GSTIN 27ABCDE1234F1Z5', expect: { hasGstin: true } },
  // bare answers to the question just asked
  { text: '8', asking: 'employees', expect: { employees: 8 } },
  { text: 'haan', asking: 'hasGstin', expect: { hasGstin: true } },
  { text: 'nahi abhi GST nahi hai', asking: 'hasGstin', expect: { hasGstin: false } },
  { text: 'Chhota Udepur', asking: 'city', expect: { city: 'Chhota Udepur' } },
  { text: 'I am a doctor', asking: 'businessType', expect: { businessType: /clinic|doctor|medical/i } },
  // traps: the right answer is to leave fields empty
  { text: 'small clinic, not many people', expect: { businessType: /clinic/i } },
  { text: "my brother's factory has 40 workers but I run a boutique alone", expect: { businessType: /boutique/i, employees: 1 } },
  { text: 'what is your best plan?', expect: {} },
  { text: 'currently in Indore, may open in Mumbai next year', expect: { city: 'Indore' } },
  { text: 'kirana dukaan hai, bas main aur meri wife', expect: { businessType: /kirana|grocery|retail/i, employees: 2 } },
  // handoff
  { text: 'please have someone call me back', expect: { wantsHuman: true } },
  { text: 'I am an insurance agent with 3 staff', expect: { businessType: /insurance/i, employees: 3 } },
];

const FIELDS = ['businessType', 'employees', 'sites', 'city', 'hasGstin', 'needs', 'cameras', 'machines', 'lines', 'vehicles', 'wantsHuman'];

/** Reduce any extractor's output to the comparable fields. */
function present(o) {
  const out = {};
  for (const f of FIELDS) {
    const v = o?.[f];
    if (v === null || v === undefined || (f === 'wantsHuman' && !v) || (Array.isArray(v) && !v.length)) continue;
    out[f] = v;
  }
  return out;
}

function score(got, c) {
  const r = { correct: 0, missed: 0, wrong: 0, invented: 0, notes: [] };
  const exp = c.expect;
  for (const f of FIELDS) {
    const e = exp[f], g = got[f];
    if (e === undefined) {
      if (g === undefined) continue;
      if (f === 'needs' && g.every((n) => (c.needsOk || []).includes(n))) continue; // acceptable extras
      r.invented++; r.notes.push(`invented ${f}=${JSON.stringify(g)}`);
      continue;
    }
    if (g === undefined) { r.missed++; r.notes.push(`missed ${f}`); continue; }
    let ok;
    if (f === 'businessType') ok = e.test(g);
    else if (f === 'city') ok = String(g).toLowerCase() === String(e).toLowerCase();
    else if (f === 'needs') ok = e.every((n) => g.includes(n)) && g.every((n) => e.includes(n) || (c.needsOk || []).includes(n));
    else ok = g === e;
    if (ok) r.correct++; else { r.wrong++; r.notes.push(`wrong ${f}=${JSON.stringify(g)} (want ${e instanceof RegExp ? e : JSON.stringify(e)})`); }
  }
  return r;
}

const modes = { heuristic: [], 'llm raw': [], 'llm checked': [], final: [] };
const useLlm = llmEnabled();
console.log(`Advisor eval: ${CASES.length} labelled messages · LLM ${useLlm ? `on (${process.env.LLM_MODEL || 'claude-haiku-5-5'})` : 'off — set ANTHROPIC_API_KEY to score the LLM too'}\n`);

for (const c of CASES) {
  // mirror chatTurn(): an explicit request for a person ends the turn before any extraction
  if (HUMAN_RE.test(c.text)) { for (const m of Object.keys(modes)) if (m === 'heuristic' || useLlm) modes[m].push(score({ wantsHuman: true }, c)); continue; }
  const heur = heuristicExtract(c.text, c.asking);
  modes.heuristic.push(score(present(heur), c));
  if (!useLlm) continue;
  try {
    const raw = await llmExtractRaw(c.text, c.asking);
    const checked = groundExtraction(raw, c.text, c.asking);
    const final = mergeExtractions(heur, checked);
    modes['llm raw'].push(score(present(raw), c));
    modes['llm checked'].push(score(present(checked), c));
    modes.final.push(score(present(final), c));
  } catch (e) {
    console.log(`  ! LLM call failed for "${c.text}": ${e.message}`);
    const fail = { correct: 0, missed: Object.keys(c.expect).length, wrong: 0, invented: 0, notes: ['LLM call failed'] };
    modes['llm raw'].push(fail); modes['llm checked'].push(fail);
    modes.final.push(score(present(heur), c)); // the app falls back to the keyword parser
  }
}

const expected = CASES.reduce((s, c) => s + Object.keys(c.expect).length, 0);
const pad = (x, n) => String(x).padEnd(n);
console.log(pad('mode', 13) + pad('correct', 9) + pad('missed', 8) + pad('wrong', 7) + pad('invented', 10) + pad('recall', 8) + 'precision');
for (const [m, rs] of Object.entries(modes)) {
  if (!rs.length) continue;
  const t = rs.reduce((a, r) => ({ correct: a.correct + r.correct, missed: a.missed + r.missed, wrong: a.wrong + r.wrong, invented: a.invented + r.invented }), { correct: 0, missed: 0, wrong: 0, invented: 0 });
  const out = t.correct + t.wrong + t.invented;
  console.log(pad(m, 13) + pad(t.correct, 9) + pad(t.missed, 8) + pad(t.wrong, 7) + pad(t.invented, 10) + pad(`${Math.round((t.correct / expected) * 100)}%`, 8) + `${out ? Math.round((t.correct / out) * 100) : 100}%`);
}
console.log(`\n(${expected} expected fields in total. recall = correct / expected; precision = correct / everything it filled in)\n`);

// Per-case detail for the mode the app uses (or the heuristic when the LLM is off)
const show = useLlm ? 'final' : 'heuristic';
console.log(`Problems in "${show}":`);
CASES.forEach((c, i) => { const n = modes[show][i].notes; if (n.length) console.log(`  "${c.text}"${c.asking ? ` [asked ${c.asking}]` : ''}\n     ${n.join('; ')}`); });

// Explanations: generate a few and count how many the validator had to reject
if (useLlm) {
  console.log('\nExplanations (validator rejects anything with prices, offers, stray numbers, foreign products, wrong language):');
  const before = llmStats.rejectedExplanations;
  const profiles = [
    { businessType: 'Dental clinic', employees: 8, sites: 1, city: 'Pune', cityTier: 1, hasGstin: true },
    { businessType: 'Kirana store', employees: 2, sites: 1, city: 'Indore', cityTier: 2, hasGstin: false },
    { businessType: 'Restaurant chain', employees: 60, sites: 4, city: 'Delhi', cityTier: 1, hasGstin: true },
  ];
  let n = 0;
  for (const p of profiles) for (const lang of ['en', 'hi']) {
    const rec = recommend(p);
    const why = await explain(rec, price(rec.items), lang);
    n++;
    console.log(`  [${lang}] ${p.businessType}: ${why}`);
  }
  console.log(`  -> ${llmStats.rejectedExplanations - before} of ${n} LLM explanations rejected and replaced by the safe template`);
  console.log(`\nTokens used: ${llmStats.inputTokens} in / ${llmStats.outputTokens} out across ${llmStats.calls} calls (${llmStats.failures} failed)`);
}

await closeStore?.();
