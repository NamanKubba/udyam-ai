// OCR with tesseract.js (runs locally, offline: language data ships in node_modules).
// Documents are processed in memory and never sent to the LLM.
import sharp from 'sharp';
import { createWorker } from 'tesseract.js';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const langPath = path.join(path.dirname(require.resolve('@tesseract.js-data/eng/package.json')), '4.0.0_best_int');

let workerP = null;
function worker() {
  workerP ??= createWorker('eng', 1, { langPath, gzip: true, cacheMethod: 'none' });
  return workerP;
}

/** Laplacian variance: low = blurry. Sharp text docs score ~450+, the planted blurry scan ~2. */
export async function sharpness(buf) {
  const { data } = await sharp(buf).greyscale().resize({ width: 1000 })
    .convolve({ width: 3, height: 3, kernel: [0, 1, 0, 1, -4, 1, 0, 1, 0], offset: 128 })
    .raw().toBuffer({ resolveWithObject: true });
  let s = 0, s2 = 0;
  for (const v of data) { s += v; s2 += v * v; }
  const m = s / data.length;
  return s2 / data.length - m * m;
}

const LABELS = /(gstin|legal name|trade name|udyam reg|enterprise name|billed to|bill date|designation|valid till|consumer no)/gi;

async function recognise(buf) {
  const w = await worker();
  const { data } = await w.recognize(buf);
  return { text: data.text, confidence: data.confidence, labels: (data.text.match(LABELS) || []).length };
}

/** OCR with automatic deskew: if few labels are found, retry at small rotations and keep the best. */
export async function ocr(buf) {
  const img = await sharp(buf).greyscale().png().toBuffer();
  let best = await recognise(img);
  let angle = 0;
  if (best.labels < 3) {
    for (const a of [-6, 6, -3, 3, -9, 9]) {
      const rot = await sharp(img).rotate(a, { background: '#ffffff' }).png().toBuffer();
      const r = await recognise(rot);
      if (r.labels > best.labels || (r.labels === best.labels && r.confidence > best.confidence)) { best = r; angle = a; }
      if (best.labels >= 5 && best.confidence >= 85) break;
    }
  }
  return { ...best, deskewAngle: angle };
}

export async function shutdownOcr() {
  if (workerP) { (await workerP).terminate(); workerP = null; }
}
