import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { THUMB_DIR, CONVERT_DIR, ensureDataDirs } from './paths.js';

ensureDataDirs();

const pendingJobs = new Map();

function thumbFile(img) {
  return path.join(THUMB_DIR, `${img.id}-${img.mtime_ms}.webp`);
}

function convertedFile(img) {
  return path.join(CONVERT_DIR, `${img.id}-${img.mtime_ms}.jpg`);
}

async function exists(file) {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

async function removeOtherVersions(dir, prefix, keepName) {
  try {
    const entries = await fs.readdir(dir);
    await Promise.all(
      entries
        .filter((name) => name.startsWith(prefix) && name !== keepName)
        .map((name) => fs.rm(path.join(dir, name), { force: true }).catch(() => {}))
    );
  } catch {
    /* ignore */
  }
}

/** Ensure a 4:3 WebP thumbnail exists for an image row; returns its path. */
export async function ensureThumb(img) {
  const target = thumbFile(img);
  if (await exists(target)) return target;
  const key = `thumb:${img.id}:${img.mtime_ms}`;
  if (pendingJobs.has(key)) return pendingJobs.get(key);

  const job = (async () => {
    const tmp = path.join(THUMB_DIR, `.tmp-${img.id}-${img.mtime_ms}-${process.pid}-${Date.now()}.webp`);
    try {
      await sharp(img.path, { failOn: 'none', animated: false, limitInputPixels: false })
        .rotate()
        .resize(560, 420, { fit: 'cover', position: 'attention' })
        .flatten({ background: '#ece8e0' })
        .webp({ quality: 78, effort: 4 })
        .toFile(tmp);
      await fs.rename(tmp, target);
      await removeOtherVersions(THUMB_DIR, `${img.id}-`, path.basename(target));
      return target;
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
  })().finally(() => pendingJobs.delete(key));

  pendingJobs.set(key, job);
  return job;
}

/** Transcode formats browsers cannot display (TIFF / HEIC) to a cached JPEG. */
export async function ensureConverted(img) {
  const target = convertedFile(img);
  if (await exists(target)) return target;
  const key = `conv:${img.id}:${img.mtime_ms}`;
  if (pendingJobs.has(key)) return pendingJobs.get(key);

  const job = (async () => {
    const tmp = path.join(CONVERT_DIR, `.tmp-${img.id}-${img.mtime_ms}-${process.pid}-${Date.now()}.jpg`);
    try {
      await sharp(img.path, { failOn: 'none', animated: false, limitInputPixels: false })
        .rotate()
        .resize({ width: 3600, height: 3600, fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: 90, mozjpeg: true })
        .toFile(tmp);
      await fs.rename(tmp, target);
      await removeOtherVersions(CONVERT_DIR, `${img.id}-`, path.basename(target));
      return target;
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
  })().finally(() => pendingJobs.delete(key));

  pendingJobs.set(key, job);
  return job;
}

/** Delete every cached thumbnail / converted file belonging to an image id. */
export async function removeImageCache(id) {
  const prefix = `${id}-`;
  for (const dir of [THUMB_DIR, CONVERT_DIR]) {
    try {
      const entries = await fs.readdir(dir);
      await Promise.all(
        entries
          .filter((name) => name.startsWith(prefix))
          .map((name) => fs.rm(path.join(dir, name), { force: true }).catch(() => {}))
      );
    } catch {
      /* ignore */
    }
  }
}

export async function removeImageCaches(ids) {
  await Promise.all(ids.map((id) => removeImageCache(id)));
}
