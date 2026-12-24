import { DatabaseSync } from 'node:sqlite';
import { DB_PATH, ensureDataDirs } from './paths.js';
import { escapeLike, nowIso } from './util.js';

ensureDataDirs();

export const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS folders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    path TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL,
    added_at TEXT NOT NULL,
    last_scanned_at TEXT,
    scanning INTEGER NOT NULL DEFAULT 0,
    scan_error TEXT
  );

  CREATE TABLE IF NOT EXISTS images (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    path TEXT NOT NULL UNIQUE COLLATE NOCASE,
    rel_dir TEXT NOT NULL DEFAULT '',
    filename TEXT NOT NULL,
    ext TEXT NOT NULL,
    size INTEGER NOT NULL DEFAULT 0,
    mtime_ms INTEGER NOT NULL DEFAULT 0,
    width INTEGER,
    height INTEGER,
    taken_at TEXT NOT NULL,
    taken_source TEXT NOT NULL DEFAULT 'file',
    exif_json TEXT,
    ocr_status TEXT NOT NULL DEFAULT 'pending',
    ocr_text TEXT NOT NULL DEFAULT '',
    ocr_error TEXT,
    ocr_at TEXT,
    hidden INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_images_folder_dir ON images(folder_id, rel_dir);
  CREATE INDEX IF NOT EXISTS idx_images_taken ON images(taken_at);
  CREATE INDEX IF NOT EXISTS idx_images_ocr ON images(ocr_status);

  CREATE TABLE IF NOT EXISTS tags (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    color TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS image_tags (
    image_id INTEGER NOT NULL REFERENCES images(id) ON DELETE CASCADE,
    tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (image_id, tag_id)
  );

  CREATE INDEX IF NOT EXISTS idx_image_tags_tag ON image_tags(tag_id);
`);

// Migration for existing databases created before the hidden flag was added.
{
  const imageColumns = db.prepare('PRAGMA table_info(images)').all();
  if (!imageColumns.some((column) => column.name === 'hidden')) {
    db.exec('ALTER TABLE images ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_images_hidden ON images(hidden)');
}

export function transaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  }
}

function placeholders(count) {
  return new Array(count).fill('?').join(',');
}

/* ------------------------------------------------------------------ */
/* Folders                                                             */
/* ------------------------------------------------------------------ */

export function getFolders() {
  return db.prepare('SELECT * FROM folders ORDER BY added_at ASC, id ASC').all();
}

export function getFolder(id) {
  return db.prepare('SELECT * FROM folders WHERE id = ?').get(id) ?? null;
}

export function createFolderRecord(folderPath, name) {
  const info = db
    .prepare('INSERT INTO folders (path, name, added_at) VALUES (?, ?, ?)')
    .run(folderPath, name, nowIso());
  return getFolder(Number(info.lastInsertRowid));
}

export function deleteFolderRecord(id) {
  db.prepare('DELETE FROM folders WHERE id = ?').run(id);
}

export function updateFolderRecord(id, patch) {
  const keys = Object.keys(patch).filter((k) => ['scanning', 'last_scanned_at', 'scan_error', 'name'].includes(k));
  if (keys.length === 0) return;
  const sql = `UPDATE folders SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`;
  db.prepare(sql).run(...keys.map((k) => patch[k]), id);
}

export function getFolderImageIds(folderId) {
  return db.prepare('SELECT id FROM images WHERE folder_id = ?').all(folderId).map((r) => r.id);
}

export function resetScanningFlags() {
  db.prepare('UPDATE folders SET scanning = 0').run();
}

/* ------------------------------------------------------------------ */
/* Images                                                              */
/* ------------------------------------------------------------------ */

export function getImage(id) {
  return db.prepare('SELECT * FROM images WHERE id = ?').get(id) ?? null;
}

export function getImagesByIds(ids) {
  const unique = [...new Set(ids.map(Number).filter(Number.isFinite))];
  if (unique.length === 0) return [];
  return db.prepare(`SELECT * FROM images WHERE id IN (${placeholders(unique.length)})`).all(...unique);
}

export function getImagesByFolder(folderId) {
  return db.prepare('SELECT * FROM images WHERE folder_id = ?').all(folderId);
}

export function insertImage(row) {
  const info = db
    .prepare(
      `INSERT INTO images
        (folder_id, path, rel_dir, filename, ext, size, mtime_ms, width, height, taken_at, taken_source, exif_json, ocr_status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
    )
    .run(
      row.folder_id,
      row.path,
      row.rel_dir,
      row.filename,
      row.ext,
      row.size,
      row.mtime_ms,
      row.width ?? null,
      row.height ?? null,
      row.taken_at,
      row.taken_source,
      row.exif_json ?? null,
      nowIso()
    );
  return Number(info.lastInsertRowid);
}

export function updateImageFile(id, row) {
  if (row.resetOcr) {
    db.prepare(
      `UPDATE images SET
         path = ?, rel_dir = ?, filename = ?, ext = ?, size = ?, mtime_ms = ?,
         width = ?, height = ?, taken_at = ?, taken_source = ?, exif_json = ?,
         ocr_status = 'pending', ocr_text = '', ocr_error = NULL, ocr_at = NULL
       WHERE id = ?`
    ).run(
      row.path,
      row.rel_dir,
      row.filename,
      row.ext,
      row.size,
      row.mtime_ms,
      row.width ?? null,
      row.height ?? null,
      row.taken_at,
      row.taken_source,
      row.exif_json ?? null,
      id
    );
  } else {
    db.prepare(
      `UPDATE images SET
         path = ?, rel_dir = ?, filename = ?, ext = ?, size = ?, mtime_ms = ?,
         width = ?, height = ?, taken_at = ?, taken_source = ?, exif_json = ?
       WHERE id = ?`
    ).run(
      row.path,
      row.rel_dir,
      row.filename,
      row.ext,
      row.size,
      row.mtime_ms,
      row.width ?? null,
      row.height ?? null,
      row.taken_at,
      row.taken_source,
      row.exif_json ?? null,
      id
    );
  }
}

export function deleteImageRecords(ids) {
  const unique = [...new Set(ids.map(Number).filter(Number.isFinite))];
  if (unique.length === 0) return;
  db.prepare(`DELETE FROM images WHERE id IN (${placeholders(unique.length)})`).run(...unique);
}

export function setImageHidden(id, hidden) {
  const info = db.prepare('UPDATE images SET hidden = ? WHERE id = ?').run(hidden ? 1 : 0, id);
  return Number(info.changes);
}

export function updateImageOcrStatus(id, status) {
  db.prepare('UPDATE images SET ocr_status = ?, ocr_error = NULL WHERE id = ?').run(status, id);
}

export function setImageOcrResult(id, status, text, error) {
  db.prepare('UPDATE images SET ocr_status = ?, ocr_text = ?, ocr_error = ?, ocr_at = ? WHERE id = ?').run(
    status,
    text ?? '',
    error ?? null,
    nowIso(),
    id
  );
}

export function resetOcrForImage(id) {
  db.prepare("UPDATE images SET ocr_status = 'pending', ocr_text = '', ocr_error = NULL, ocr_at = NULL WHERE id = ?").run(id);
}

export function resetStuckOcr() {
  db.prepare("UPDATE images SET ocr_status = 'pending' WHERE ocr_status = 'processing'").run();
}

export function getPendingOcrIds() {
  return db.prepare("SELECT id FROM images WHERE ocr_status = 'pending' ORDER BY id ASC").all().map((r) => r.id);
}

export function getOcrCounts() {
  const rows = db.prepare('SELECT ocr_status AS status, COUNT(*) AS count FROM images GROUP BY ocr_status').all();
  const counts = { total: 0, pending: 0, processing: 0, done: 0, failed: 0 };
  for (const row of rows) {
    counts.total += row.count;
    if (row.status in counts) counts[row.status] = row.count;
  }
  counts.remaining = counts.pending + counts.processing;
  return counts;
}

export function getDirCounts() {
  return db.prepare('SELECT folder_id, rel_dir, COUNT(*) AS count FROM images WHERE hidden = 0 GROUP BY folder_id, rel_dir').all();
}

export function getStats() {
  const totalImages = db.prepare('SELECT COUNT(*) AS c FROM images WHERE hidden = 0').get().c;
  const hiddenImages = db.prepare('SELECT COUNT(*) AS c FROM images WHERE hidden = 1').get().c;
  const totalFolders = db.prepare('SELECT COUNT(*) AS c FROM folders').get().c;
  const totalTags = db.prepare('SELECT COUNT(*) AS c FROM tags').get().c;
  const scanningFolders = db.prepare('SELECT COUNT(*) AS c FROM folders WHERE scanning = 1').get().c;
  return { totalImages, hiddenImages, totalFolders, totalTags, scanningFolders, ocr: getOcrCounts() };
}

/* ------------------------------------------------------------------ */
/* Tags                                                                */
/* ------------------------------------------------------------------ */

export function listTags() {
  return db
    .prepare(
      `SELECT t.id, t.name, t.color, t.created_at,
        (SELECT COUNT(*) FROM image_tags it JOIN images i ON i.id = it.image_id AND i.hidden = 0 WHERE it.tag_id = t.id) AS count
       FROM tags t
       ORDER BY t.name COLLATE NOCASE ASC`
    )
    .all();
}

export function getUntaggedCount() {
  return db
    .prepare(
      `SELECT COUNT(*) AS c FROM images i
       WHERE i.hidden = 0
         AND NOT EXISTS (SELECT 1 FROM image_tags it WHERE it.image_id = i.id)`
    )
    .get().c;
}

export function getTag(id) {
  return db.prepare('SELECT * FROM tags WHERE id = ?').get(id) ?? null;
}

export function findTagByName(name) {
  return db.prepare('SELECT * FROM tags WHERE name = ? COLLATE NOCASE').get(name) ?? null;
}

export function insertTag(name, color) {
  const info = db.prepare('INSERT INTO tags (name, color, created_at) VALUES (?, ?, ?)').run(name, color, nowIso());
  return getTag(Number(info.lastInsertRowid));
}

export function deleteTagRecord(id) {
  db.prepare('DELETE FROM tags WHERE id = ?').run(id);
}

export function getImageTags(imageId) {
  return db
    .prepare(
      `SELECT t.id, t.name, t.color FROM image_tags it JOIN tags t ON t.id = it.tag_id
       WHERE it.image_id = ? ORDER BY t.name COLLATE NOCASE ASC`
    )
    .all(imageId);
}

export function getAllImageTagLinks() {
  return db
    .prepare(
      `SELECT it.image_id, t.id, t.name, t.color FROM image_tags it JOIN tags t ON t.id = it.tag_id
       ORDER BY t.name COLLATE NOCASE ASC`
    )
    .all();
}

/* ------------------------------------------------------------------ */
/* Image queries                                                       */
/* ------------------------------------------------------------------ */

const SORT_SQL = {
  newest: 'i.taken_at DESC, i.id DESC',
  oldest: 'i.taken_at ASC, i.id ASC',
  name: 'i.filename COLLATE NOCASE ASC, i.taken_at DESC, i.id DESC',
  name_desc: 'i.filename COLLATE NOCASE DESC, i.taken_at DESC, i.id DESC',
  added: 'i.created_at DESC, i.id DESC',
};

export function normalizeSort(sort) {
  return Object.hasOwn(SORT_SQL, sort) ? sort : 'newest';
}

export function normalizeDir(dir) {
  return String(dir ?? '')
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\/{2,}/g, '/');
}

/**
 * Query images with optional folder, sub-directory, tag and full-text filters.
 * Text search matches OCR text, filename and tag names (all tokens must match).
 */
export function queryImages({ folderId = null, dir = '', tagId = null, untagged = false, hidden = false, q = '', sort = 'newest' } = {}) {
  const where = [];
  const params = [];
  const cleanDir = normalizeDir(dir);
  const tokens = String(q ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8);

  // Hidden photos are opt-in: the normal library view never includes them.
  where.push(hidden ? 'i.hidden = 1' : 'i.hidden = 0');

  if (folderId != null) {
    where.push('i.folder_id = ?');
    params.push(folderId);
    if (cleanDir) {
      where.push("(i.rel_dir = ? OR i.rel_dir LIKE ? ESCAPE '\\')");
      params.push(cleanDir, `${escapeLike(cleanDir)}/%`);
    }
  }

  if (untagged) {
    where.push('NOT EXISTS (SELECT 1 FROM image_tags it0 WHERE it0.image_id = i.id)');
  } else if (tagId != null) {
    where.push('EXISTS (SELECT 1 FROM image_tags it1 WHERE it1.image_id = i.id AND it1.tag_id = ?)');
    params.push(tagId);
  }

  for (const token of tokens) {
    const like = `%${escapeLike(token)}%`;
    where.push(
      `(i.ocr_text LIKE ? ESCAPE '\\' OR i.filename LIKE ? ESCAPE '\\' OR EXISTS (
         SELECT 1 FROM image_tags it2 JOIN tags t2 ON t2.id = it2.tag_id
         WHERE it2.image_id = i.id AND t2.name LIKE ? ESCAPE '\\'
       ))`
    );
    params.push(like, like, like);
  }

  const sql = `SELECT i.* FROM images i ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY ${SORT_SQL[normalizeSort(sort)]}`;
  return { rows: db.prepare(sql).all(...params), tokens };
}

export function closeDatabase() {
  try {
    db.close();
  } catch {
    /* ignore */
  }
}
