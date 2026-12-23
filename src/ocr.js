import fs from 'node:fs/promises';
import sharp from 'sharp';
import Tesseract from 'tesseract.js';
import { TESSDATA_DIR, TESS_CACHE_DIR } from './paths.js';
import * as store from './store.js';
import { broadcast } from './events.js';
import { normalizeOcrText } from './metadata.js';

const { createWorker, PSM } = Tesseract;

let worker = null;
let workerPromise = null;
let queue = [];
let queued = new Set();
let running = false;
let current = null;
let shuttingDown = false;

function snapshot(state) {
  const counts = store.getOcrCounts();
  return {
    state,
    ...counts,
    active: running || queue.length > 0 || counts.processing > 0,
    current: current?.filename ?? null,
    queued: queue.length,
  };
}

function emitOcr(state = 'progress') {
  broadcast('ocr', snapshot(state));
}

export function getOcrSnapshot() {
  return snapshot(running ? 'progress' : queue.length ? 'queued' : 'idle');
}

async function prepareImage(filePath) {
  const base = sharp(filePath, { failOn: 'none', animated: false, limitInputPixels: false })
    .rotate()
    .resize({ width: 1800, height: 1800, fit: 'inside', withoutEnlargement: false })
    .flatten({ background: '#ffffff' })
    .grayscale();

  let pipeline = base;
  try {
    const stats = await base.clone().stats();
    const mean = stats.channels?.[0]?.mean ?? 128;
    // Invert dark-mode screenshots so Tesseract sees dark text on a light background.
    if (mean < 105) pipeline = pipeline.negate();
    pipeline = pipeline.normalize();
  } catch {
    /* keep un-normalised grayscale */
  }
  return pipeline.png().toBuffer();
}

async function getOrCreateWorker() {
  if (worker) return worker;
  if (!workerPromise) {
    workerPromise = (async () => {
      await fs.mkdir(TESS_CACHE_DIR, { recursive: true });
      const created = await createWorker('chi_sim+eng', 1, {
        langPath: TESSDATA_DIR,
        cachePath: TESS_CACHE_DIR,
        gzip: true,
      });
      try {
        await created.setParameters({ tessedit_pageseg_mode: PSM.AUTO });
      } catch {
        /* default page segmentation is fine */
      }
      worker = created;
      return created;
    })().catch((err) => {
      workerPromise = null;
      throw err;
    });
  }
  return workerPromise;
}

async function resetWorker() {
  const old = worker;
  worker = null;
  workerPromise = null;
  if (old) {
    try {
      await old.terminate();
    } catch {
      /* ignore */
    }
  }
}

async function processQueue() {
  while (queue.length > 0 && !shuttingDown) {
    const id = queue.shift();
    queued.delete(id);
    const row = store.getImage(id);
    if (!row) continue;
    if (row.ocr_status !== 'pending') continue;

    current = { id, filename: row.filename };
    store.updateImageOcrStatus(id, 'processing');
    emitOcr('progress');

    try {
      const w = await getOrCreateWorker();
      const buffer = await prepareImage(row.path);
      const { data } = await w.recognize(buffer);
      if (shuttingDown) break;
      if (!store.getImage(id)) continue; // image was removed while recognising
      const text = normalizeOcrText(data?.text ?? '');
      store.setImageOcrResult(id, 'done', text, null);
      broadcast('image-ocr', { id, ocr_status: 'done', has_text: text.length > 0 });
    } catch (err) {
      const message = String(err?.message || err || 'OCR failed').slice(0, 500);
      if (store.getImage(id)) {
        store.setImageOcrResult(id, 'failed', '', message);
        broadcast('image-ocr', { id, ocr_status: 'failed', error: message });
      }
      await resetWorker();
    } finally {
      current = null;
      emitOcr('progress');
    }
  }
}

function kick() {
  if (running || shuttingDown) return;
  running = true;
  processQueue()
    .catch((err) => {
      console.error('[ocr] queue error:', err);
    })
    .finally(() => {
      running = false;
      if (queue.length > 0 && !shuttingDown) {
        kick();
        return;
      }
      emitOcr('idle');
    });
}

/** Add pending image ids to the OCR queue. Duplicates and non-pending rows are ignored. */
export function enqueueOcr(ids) {
  if (shuttingDown) return 0;
  let added = 0;
  for (const rawId of ids ?? []) {
    const id = Number(rawId);
    if (!Number.isFinite(id)) continue;
    if (queued.has(id) || current?.id === id) continue;
    const row = store.getImage(id);
    if (!row || row.ocr_status !== 'pending') continue;
    queue.push(id);
    queued.add(id);
    added += 1;
  }
  if (added > 0) {
    emitOcr('queued');
    kick();
  }
  return added;
}

export function enqueuePendingOcr() {
  return enqueueOcr(store.getPendingOcrIds());
}

/** Force a fresh OCR pass for one image (used by the viewer's "重新识别" button). */
export function retryOcr(id) {
  const row = store.getImage(id);
  if (!row) return { ok: false, error: '图片不存在' };
  if (row.ocr_status === 'processing' && current?.id === row.id) {
    return { ok: true, alreadyRunning: true };
  }
  store.resetOcrForImage(id);
  // Remove stale queue entry, if any, then re-add.
  queue = queue.filter((qid) => qid !== id);
  queued.delete(id);
  enqueueOcr([id]);
  emitOcr(running ? 'progress' : 'queued');
  return { ok: true };
}

export async function shutdownOcr() {
  shuttingDown = true;
  queue = [];
  queued.clear();
  await resetWorker();
}
