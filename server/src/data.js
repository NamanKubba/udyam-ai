// Reference data: product catalogue, GSTIN + Udyam registries, historical leads, sample KYC documents.
//
// - With MongoDB (MONGODB_URI set): everything is read from MongoDB collections
//   (catalogue, gstin_registry, udyam_registry, leads, kyc_samples). If a collection is empty, it is
//   seeded once from the CSV/PNG files in server/data — after that the files are not read.
// - Without MongoDB: read straight from the files (offline demo + unit tests).
//
// Exports are filled in place, so modules that imported them see the loaded data.
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'csv-parse/sync';
import { fileURLToPath } from 'node:url';
import { Binary } from 'mongodb';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const SAMPLES_DIR = path.join(DATA_DIR, 'kyc_documents');

const readCsv = (f) => parse(fs.readFileSync(path.join(DATA_DIR, f)), { columns: true, skip_empty_lines: true });

// ---------- CSV row -> clean typed document ----------
const toProduct = (p) => ({
  id: p.product_id,
  category: p.category,
  name: p.product_name,
  description: p.description,
  unit: p.unit,
  priceMin: +p.price_min_inr_per_month,
  priceMax: +p.price_max_inr_per_month,
  setup: +p.one_time_setup_inr,
  minContract: +p.min_contract_months,
  tiers: p.available_city_tiers.split(';').map(Number),
  minEmployees: +p.min_employees,
  minSites: +p.min_sites,
  requiresGstin: p.requires_gstin === 'Y',
  requiresOneOf: p.requires_one_of ? p.requires_one_of.split('|') : [],
  installDays: +p.typical_install_days,
  segments: p.target_segments.split(';'),
});
const toLead = (l) => ({
  ...l,
  employee_count: +l.employee_count,
  num_sites: +l.num_sites,
  city_tier: +l.city_tier,
  monthly_telecom_spend_inr: +l.monthly_telecom_spend_inr || 0,
  acquisition_cost_inr: +l.acquisition_cost_inr || 0,
  monthly_bundle_value_inr: +l.monthly_bundle_value_inr || 0,
  customer_follow_up_calls: +l.customer_follow_up_calls || 0,
  days_lead_to_activation: l.days_lead_to_activation ? +l.days_lead_to_activation : null,
});

const fromFiles = {
  catalogue: () => readCsv('product_catalogue.csv').map(toProduct),
  gstin_registry: () => readCsv('mock_gstin_registry.csv'),
  udyam_registry: () => readCsv('mock_udyam_registry.csv'),
  leads: () => readCsv('smb_leads.csv').map(toLead),
};

// ---------- live exports (filled by fill()) ----------
export const catalogue = [];
export const productById = {};
export const gstinRegistry = new Map();
export const udyamRegistry = new Map();
export const leads = [];
export const cities = {};        // city -> tier/state (learned from leads)
export const businessTypes = {}; // business type -> segment (majority vote from leads)
let sampleNames = new Set();     // sample KYC document file names
let sampleSource = null;         // mongo db handle, or null for files

function fill({ catalogue: cat, gstin_registry: g, udyam_registry: u, leads: ls }) {
  catalogue.splice(0, catalogue.length, ...cat);
  for (const k of Object.keys(productById)) delete productById[k];
  for (const p of cat) productById[p.id] = p;
  gstinRegistry.clear(); for (const r of g) gstinRegistry.set(r.gstin, r);
  udyamRegistry.clear(); for (const r of u) udyamRegistry.set(r.udyam_number, r);
  leads.splice(0, leads.length, ...ls);

  for (const k of Object.keys(cities)) delete cities[k];
  for (const l of ls) cities[l.city.toLowerCase()] = { city: l.city, tier: l.city_tier, state: l.state };
  const votes = {};
  for (const l of ls) {
    const k = l.business_type.toLowerCase();
    votes[k] ??= {};
    votes[k][l.segment] = (votes[k][l.segment] || 0) + 1;
  }
  for (const k of Object.keys(businessTypes)) delete businessTypes[k];
  for (const [t, v] of Object.entries(votes)) businessTypes[t] = Object.entries(v).sort((a, b) => b[1] - a[1])[0][0];
}

// Offline / test mode: load from files straight away so plain imports work.
if (!process.env.MONGODB_URI || process.env.UDYAM_CLOUD === '1') {
  fill(Object.fromEntries(Object.entries(fromFiles).map(([k, f]) => [k, f()])));
  sampleNames = new Set(fs.existsSync(SAMPLES_DIR) ? fs.readdirSync(SAMPLES_DIR).filter((f) => f.endsWith('.png')) : []);
}

const KEYS = { catalogue: 'id', gstin_registry: 'gstin', udyam_registry: 'udyam_number', leads: 'lead_id' };

/** Load all reference data from MongoDB, seeding empty collections from the files once. */
export async function loadReferenceData(mdb) {
  if (!mdb) return 'files';
  const loaded = {};
  for (const [coll, key] of Object.entries(KEYS)) {
    const c = mdb.collection(coll);
    await c.createIndex({ [key]: 1 }, { unique: true });
    if ((await c.estimatedDocumentCount()) === 0) {
      const rows = fromFiles[coll]();
      await c.insertMany(rows.map((r) => ({ ...r })));
      console.log(`Data: seeded ${rows.length} ${coll} documents into MongoDB from files`);
    }
    loaded[coll] = (await c.find({}, { projection: { _id: 0 } }).sort({ [key]: 1 }).toArray());
  }
  fill(loaded);

  // sample KYC documents (binary PNGs, ~5 MB total)
  const s = mdb.collection('kyc_samples');
  if ((await s.estimatedDocumentCount()) === 0 && fs.existsSync(SAMPLES_DIR)) {
    const files = fs.readdirSync(SAMPLES_DIR).filter((f) => /^K\d{2}_[a-z_]+\.png$/.test(f));
    for (const f of files) {
      await s.insertOne({ _id: f, applicant: f.slice(0, 3), slot: f.slice(4, -4), contentType: 'image/png', data: new Binary(fs.readFileSync(path.join(SAMPLES_DIR, f))) });
    }
    console.log(`Data: seeded ${files.length} sample KYC documents into MongoDB`);
  }
  sampleNames = new Set((await s.find({}, { projection: { _id: 1 } }).toArray()).map((d) => d._id));
  sampleSource = mdb;
  console.log(`Data: from MongoDB — ${catalogue.length} products, ${gstinRegistry.size} GSTINs, ${udyamRegistry.size} Udyam records, ${leads.length} leads, ${sampleNames.size} sample documents`);
  return 'mongodb';
}

export const hasSample = (name) => sampleNames.has(name);
/** Returns the PNG bytes of a sample KYC document, or null. */
export async function getSample(name) {
  if (!sampleNames.has(name)) return null;
  if (sampleSource) {
    const d = await sampleSource.collection('kyc_samples').findOne({ _id: name });
    return d ? Buffer.from(d.data.buffer) : null;
  }
  return fs.readFileSync(path.join(SAMPLES_DIR, name));
}

// "today" for every date-based check, as the dataset README instructs
export const TODAY = new Date(process.env.TODAY || '2026-07-15T00:00:00Z');
