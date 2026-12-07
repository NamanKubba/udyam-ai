// Identifier validation, OCR clean-up and masking.
const CH = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const UDYAM_RE = /^UDYAM-[A-Z]{2}-\d{2}-\d{7}$/;

export function gstinChecksum(g14) {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = CH.indexOf(g14[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(v / 36) + (v % 36);
  }
  return CH[(36 - (sum % 36)) % 36];
}

export function validateGstin(g) {
  if (!g) return { ok: false, reason: 'missing' };
  if (!GSTIN_RE.test(g)) return { ok: false, reason: 'format' };
  if (gstinChecksum(g.slice(0, 14)) !== g[14]) return { ok: false, reason: 'checksum' };
  return { ok: true };
}

// Fix common OCR confusions using the known GSTIN layout: DD AAAAA DDDD A X Z X
const toDigit = { O: '0', Q: '0', D: '0', I: '1', L: '1', Z: '2', S: '5', B: '8', G: '6' };
const toAlpha = { 0: 'O', 1: 'I', 2: 'Z', 5: 'S', 8: 'B', 6: 'G' };
export function normaliseGstin(raw) {
  if (!raw) return null;
  const s = raw.toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (s.length !== 15) return s || null;
  const layout = 'DDAAAAADDDDAXZX';
  const fixed = [...s].map((c, i) => (layout[i] === 'D' ? toDigit[c] || c : layout[i] === 'A' ? toAlpha[c] || c : layout[i] === 'Z' ? 'Z' : c)).join('');
  // position 13 (index 12) is entity number 1-9/A-Z; leave it. Try the fixed version, else the raw one.
  if (validateGstin(fixed).ok) return fixed;
  // try O<->0 swaps in ambiguous positions (12, 14)
  for (const i of [12, 14]) {
    for (const [a, b] of [['0', 'O'], ['O', '0'], ['1', 'I'], ['I', '1']]) {
      if (fixed[i] === a) { const t = fixed.slice(0, i) + b + fixed.slice(i + 1); if (validateGstin(t).ok) return t; }
    }
  }
  return fixed;
}

export function normaliseUdyam(raw) {
  if (!raw) return null;
  const s = raw.toUpperCase().replace(/\s+/g, '').replace(/[—–]/g, '-');
  const m = s.match(/UDYAM-?([A-Z]{2})-?([0-9O]{2})-?([0-9O]{7})/);
  if (!m) return null;
  return `UDYAM-${m[1]}-${m[2].replace(/O/g, '0')}-${m[3].replace(/O/g, '0')}`;
}

export const STATE_CODES = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat', '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa', '32': 'Kerala', '33': 'Tamil Nadu', '36': 'Telangana', '37': 'Andhra Pradesh',
};

// ---------- masking (UI + logs) ----------
export const maskGstin = (g) => (g && g.length === 15 ? `${g.slice(0, 2)}${'•'.repeat(10)}${g.slice(12)}` : g ? '•••' : '');
export const maskUdyam = (u) => (u ? u.replace(/(\d{3})\d{4}$/, '•••$1').replace(/-(\d{3})•••(\d{3})$/, '-•••$1') : '');
export const maskId = (s) => (s ? s.replace(/[0-9](?=[0-9]{3})/g, '•') : '');

// ---------- fuzzy name / address matching ----------
const STOP = /\b(pvt|private|ltd|limited|llp|the|and|&|prop|m\/s|co)\b/g;
export const normName = (s) => (s || '').toLowerCase().replace(/[^a-z0-9& ]/g, ' ').replace(STOP, ' ').replace(/\s+/g, ' ').trim();

function lev(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
export function similarity(a, b) {
  const x = normName(a), y = normName(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.length > 4 && y.length > 4 && (x.endsWith(y) || y.endsWith(x) || x.startsWith(y) || y.startsWith(x))) return 0.9;
  return 1 - lev(x, y) / Math.max(x.length, y.length);
}
export const addrKey = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
