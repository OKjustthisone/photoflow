import fs from 'node:fs/promises';
import path from 'node:path';
import chokidar from 'chokidar';
import * as store from './store.js';
import { broadcast } from './events.js';
import { readImageMetadata, isImageFile, extOf } from './metadata.js';
import { toPosix, pathKey, nowIso } from './util.js';
import { removeImageCache } from './cache.js';
import { enqueueOcr, enqueuePendingOcr } from './ocr.js';

const SKIP_DIRS = new Set([
  'node_modules',
  '$RECYCLE.BIN',
  'System Volume Information',
  'Config.Msi',
  'Recovery',
  '@eaDir',
  '#recycle',
  '.Trash',
  '.Trashes',
]);

const activeScans = new Map();
const pendingRescans = new Set();
const watchers = new Map();
const watcherTimers = new Map();

function shouldSkipDir(name) {
  return name.startsWith('.') || SKIP_DIRS.has(name);
}

async function walkImages(root, onFile) {
  async function walk(dir) {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (shouldSkipDir(entry.name)) continue;
        await walk(full);
      } else if (entry.isFile() && isImageFile(entry.name)) {
        let stat;
        try {
          stat = await fs.stat(full);
        } catch {
          continue;
        }
        const relDir = toPosix(path.relative(root, dir));
        onFile({
          path: full,
          rel_dir: relDir,
          filename: entry.name,
          ext: extOf(entry.name),
          size: stat.size,
          mtime_ms: Math.trunc(stat.mtimeMs),
          mtime: stat.mtime,
        });
      }
    }
  }
  await walk(root);
}

async function doScan(folderId) {
  const folder = store.getFolder(folderId);
  if (!folder) return { aborted: true };

  store.updateFolderRecord(folderId, { scanning: 1, scan_error: null });
  broadcast('scan', { state: 'start', folderId, folderName: folder.name });
  broadcast('library', { reason: 'scan-start', folderId });

  try {
    let rootStat;
    try {
      rootStat = await fs.stat(folder.path);
    } catch {
      throw new Error('文件夹不存在或无法访问');
    }
    if (!rootStat.isDirectory()) throw new Error('路径不是文件夹');

    const files = [];
    await walkImages(folder.path, (file) => files.push(file));
    if (!store.getFolder(folderId)) return { aborted: true };

    const existingRows = store.getImagesByFolder(folderId);
    const existing = new Map(existingRows.map((row) => [pathKey(row.path), row]));
    const seen = new Set(files.map((file) => pathKey(file.path)));

    let done = 0;
    let added = 0;
    let updated = 0;
    let removed = 0;
    let lastProgressAt = 0;
    let lastLibraryAt = 0;
    const ocrIds = [];
    const total = files.length;
    const queue = files.slice();
    const folderName = folder.name;

    const emitProgress = (force = false) => {
      const now = Date.now();
      if (!force && now - lastProgressAt < 160) return;
      lastProgressAt = now;
      broadcast('scan', {
        state: 'progress',
        folderId,
        folderName,
        processed: done,
        total,
        added,
        updated,
        removed,
      });
      if (added + updated > 0 && now - lastLibraryAt > 1400) {
        lastLibraryAt = now;
        broadcast('library', { reason: 'scan-progress', folderId });
      }
    };

    const worker = async () => {
      while (queue.length > 0) {
        if (!store.getFolder(folderId)) return;
        const file = queue.shift();
        const key = pathKey(file.path);
        const previous = existing.get(key);

        if (previous && previous.size === file.size && previous.mtime_ms === file.mtime_ms) {
          done += 1;
          emitProgress();
          continue;
        }

        const meta = await readImageMetadata(file.path, { mtime: file.mtime });
        if (!store.getFolder(folderId)) return;

        if (previous) {
          const contentChanged = previous.size !== file.size || previous.mtime_ms !== file.mtime_ms;
          store.updateImageFile(previous.id, {
            path: file.path,
            rel_dir: file.rel_dir,
            filename: file.filename,
            ext: file.ext,
            size: file.size,
            mtime_ms: file.mtime_ms,
            width: meta.width,
            height: meta.height,
            taken_at: meta.taken_at,
            taken_source: meta.taken_source,
            exif_json: meta.exif_json,
            resetOcr: contentChanged,
          });
          if (contentChanged) ocrIds.push(previous.id);
          updated += 1;
        } else {
          const id = store.insertImage({
            folder_id: folderId,
            path: file.path,
            rel_dir: file.rel_dir,
            filename: file.filename,
            ext: file.ext,
            size: file.size,
            mtime_ms: file.mtime_ms,
            width: meta.width,
            height: meta.height,
            taken_at: meta.taken_at,
            taken_source: meta.taken_source,
            exif_json: meta.exif_json,
          });
          ocrIds.push(id);
          added += 1;
        }
        done += 1;
        emitProgress();
      }
    };

    await Promise.all([worker(), worker(), worker(), worker()]);
    if (!store.getFolder(folderId)) return { aborted: true };

    // Remove records whose files disappeared from disk.
    for (const [key, previous] of existing) {
      if (!seen.has(key)) {
        store.deleteImageRecords([previous.id]);
        removeImageCache(previous.id).catch(() => {});
        removed += 1;
      }
    }

    store.updateFolderRecord(folderId, { scanning: 0, last_scanned_at: nowIso(), scan_error: null });
    broadcast('scan', {
      state: 'done',
      folderId,
      folderName,
      processed: total,
      total,
      added,
      updated,
      removed,
    });
    broadcast('library', { reason: 'scan-done', folderId });
    if (ocrIds.length > 0) enqueueOcr(ocrIds);
    return { added, updated, removed, total };
  } catch (err) {
    const message = String(err?.message || err || '扫描失败');
    if (store.getFolder(folderId)) {
      store.updateFolderRecord(folderId, { scanning: 0, scan_error: message });
      broadcast('scan', { state: 'error', folderId, folderName: folder.name, error: message });
      broadcast('library', { reason: 'scan-error', folderId });
    }
    return { error: message };
  }
}

/** Scan one folder. Concurrent requests for the same folder are coalesced and re-run once. */
export function scanFolder(folderId) {
  const id = Number(folderId);
  if (activeScans.has(id)) {
    pendingRescans.add(id);
    return activeScans.get(id);
  }
  const promise = doScan(id)
    .catch((err) => {
      console.error('[scan] unexpected error:', err);
      return { error: String(err?.message || err) };
    })
    .finally(() => {
      activeScans.delete(id);
      if (pendingRescans.has(id)) {
        pendingRescans.delete(id);
        setTimeout(() => {
          if (store.getFolder(id)) scanFolder(id);
        }, 200);
      }
    });
  activeScans.set(id, promise);
  return promise;
}

function scheduleRescan(folderId) {
  if (watcherTimers.has(folderId)) clearTimeout(watcherTimers.get(folderId));
  watcherTimers.set(
    folderId,
    setTimeout(() => {
      watcherTimers.delete(folderId);
      if (store.getFolder(folderId)) scanFolder(folderId);
    }, 900)
  );
}

export function watchFolder(folder) {
  if (!folder) return;
  unwatchFolder(folder.id);
  const rootKey = pathKey(folder.path);
  try {
    const watcher = chokidar.watch(folder.path, {
      ignoreInitial: true,
      depth: 30,
      awaitWriteFinish: { stabilityThreshold: 600, pollInterval: 120 },
      ignored: (p) => {
        if (pathKey(p) === rootKey) return false;
        return shouldSkipDir(path.basename(p));
      },
    });
    watcher.on('all', () => scheduleRescan(folder.id));
    watcher.on('error', (err) => {
      console.warn(`[watch] ${folder.path}:`, err?.message || err);
    });
    watchers.set(folder.id, watcher);
  } catch (err) {
    console.warn(`[watch] unable to watch ${folder.path}:`, err?.message || err);
  }
}

export function unwatchFolder(folderId) {
  const id = Number(folderId);
  if (watcherTimers.has(id)) {
    clearTimeout(watcherTimers.get(id));
    watcherTimers.delete(id);
  }
  pendingRescans.delete(id);
  const watcher = watchers.get(id);
  if (watcher) {
    watchers.delete(id);
    watcher.close().catch(() => {});
  }
}

export async function addFolder(folderPath, name) {
  const folder = store.createFolderRecord(folderPath, name);
  broadcast('library', { reason: 'folder-added', folderId: folder.id });
  watchFolder(folder);
  // Scan in the background; clients follow progress over SSE.
  scanFolder(folder.id).catch(() => {});
  return folder;
}

export async function removeFolder(folderId) {
  const id = Number(folderId);
  const folder = store.getFolder(id);
  if (!folder) return null;
  unwatchFolder(id);
  const imageIds = store.getFolderImageIds(id);
  store.deleteFolderRecord(id);
  await Promise.all(imageIds.map((imageId) => removeImageCache(imageId).catch(() => {})));
  broadcast('library', { reason: 'folder-removed', folderId: id });
  return { id, removedImages: imageIds.length };
}

export async function rescanAllFolders() {
  const folders = store.getFolders();
  const results = await Promise.allSettled(folders.map((folder) => scanFolder(folder.id)));
  enqueuePendingOcr();
  return results.map((r) => (r.status === 'fulfilled' ? r.value : { error: String(r.reason) }));
}

export async function closeAllWatchers() {
  for (const id of [...watchers.keys()]) unwatchFolder(id);
  for (const timer of watcherTimers.values()) clearTimeout(timer);
  watcherTimers.clear();
}

/** Called once at startup: resets stale flags, starts watchers and rescans folders in the background. */
export function startScanner() {
  store.resetScanningFlags();
  const folders = store.getFolders();
  for (const folder of folders) watchFolder(folder);
  (async () => {
    for (const folder of folders) {
      await scanFolder(folder.id);
    }
    enqueuePendingOcr();
  })().catch((err) => console.error('[scan] startup error:', err));
}
