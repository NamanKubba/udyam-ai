// Runs Smart KYC on all 12 specimen applicants and prints the result table.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../src/data.js';
import { verifyKyc } from '../src/kyc.js';
import { shutdownOcr } from '../src/ocr.js';

const dir = path.join(DATA_DIR, 'kyc_documents');
const map = { gst: 'gst_certificate', udyam: 'udyam_certificate', id: 'signatory_id', address: 'address_proof' };
for (let i = 1; i <= 12; i++) {
  const k = `K${String(i).padStart(2, '0')}`;
  const docs = {};
  for (const [slot, f] of Object.entries(map)) { const p = path.join(dir, `${k}_${f}.png`); if (fs.existsSync(p)) docs[slot] = fs.readFileSync(p); }
  const r = await verifyKyc(docs);
  console.log(`\n${k}  ${r.decision.toUpperCase()}  ${r.summary.businessName || ''}`);
  for (const c of r.checks.filter((c) => c.status !== 'pass')) console.log(`   [${c.status}] ${c.doc}: ${c.en}`);
}
await shutdownOcr();
