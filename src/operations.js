import fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import * as store from './store.js';
import { broadcast } from './events.js';
import { scanFolder } from './scanner.js';
import { removeImageCache } from './cache.js';
import { normalizePathInput, isSameOrInside, pathKey, toPosix, httpError } from './util.js';
import { extOf } from './metadata.js';
import { APP_TRASH_DIR } from './paths.js';

export const TAG_COLORS = ['#E85D3F', '#D99A2B', '#3E8E7E', '#4C7FB8', '#8B6BB8', '#C85C8E', '#5C8A3C', '#6B7280'];
const DEFAULT_TAG_COLOR = TAG_COLORS[0];

function normalizeColor(color) {
  const value = String(color ?? '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(value) ? value.toUpperCase() : DEFAULT_TAG_COLOR;
}

function normalizeTagName(name) {
  return String(name ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeIds(ids) {
  return [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
}

/* ------------------------------------------------------------------ */
/* Tags                                                                */
/* ------------------------------------------------------------------ */

function resolveTagId(name, color, allTagsByName) {
  const clean = normalizeTagName(name);
  if (!clean) return null;
  if (clean.length > 24) throw httpError(400, '标签名称不能超过 24 个字');
  const existing = allTagsByName.get(clean.toLowerCase());
  if (existing) return existing.id;
  const tag = store.insertTag(clean, normalizeColor(color));
  allTagsByName.set(clean.toLowerCase(), tag);
  return tag.id;
}

export function createTag(name, color) {
  const clean = normalizeTagName(name);
  if (!clean) throw httpError(400, '请输入标签名称');
  if (clean.length > 24) throw httpError(400, '标签名称不能超过 24 个字');
  if (store.findTagByName(clean)) throw httpError(409, '已存在同名标签');
  const tag = store.insertTag(clean, normalizeColor(color));
  broadcast('library', { reason: 'tags' });
  return { ...tag, count: 0 };
}

export function deleteTag(id) {
  const tag = store.getTag(id);
  if (!tag) throw httpError(404, '标签不存在');
  store.deleteTagRecord(id);
  broadcast('library', { reason: 'tags' });
  return { id: tag.id, name: tag.name };
}

/**
 * Add/remove tags on many images, optionally creating a new tag in the same call.
 */
export function assignTags({ ids, addTagIds = [], removeTagIds = [], newTagName = null, newTagColor = null }) {
  const cleanImageIds = normalizeIds(ids);
  if (cleanImageIds.length === 0) throw httpError(400, '请先选择图片');
  const images = store.getImagesByIds(cleanImageIds);
  const existingIds = images.map((img) => img.id);
  if (existingIds.length === 0) throw httpError(404, '所选图片不存在');

  const allTags = store.listTags();
  const tagByName = new Map(allTags.map((tag) => [tag.name.toLowerCase(), tag]));
  const validTagIds = new Set(allTags.map((tag) => tag.id));
  const addSet = new Set(normalizeIds(addTagIds).filter((id) => validTagIds.has(id)));
  const removeSet = new Set(normalizeIds(removeTagIds).filter((id) => validTagIds.has(id)));

  if (newTagName != null && String(newTagName).trim() !== '') {
    const newId = resolveTagId(newTagName, newTagColor, tagByName);
    if (newId) {
      addSet.add(newId);
      removeSet.delete(newId);
    }
  }

  if (addSet.size === 0 && removeSet.size === 0) {
    throw httpError(400, '请选择要添加或移除的标签');
  }

  const insertStmt = store.db.prepare('INSERT OR IGNORE INTO image_tags (image_id, tag_id) VALUES (?, ?)');
  const deleteStmt = store.db.prepare('DELETE FROM image_tags WHERE image_id = ? AND tag_id = ?');
  let linksAdded = 0;
  let linksRemoved = 0;

  store.transaction(() => {
    for (const imageId of existingIds) {
      for (const tagId of removeSet) {
        const info = deleteStmt.run(imageId, tagId);
        linksRemoved += Number(info.changes);
      }
      for (const tagId of addSet) {
        const info = insertStmt.run(imageId, tagId);
        linksAdded += Number(info.changes);
      }
    }
  });

  broadcast('library', { reason: 'tags' });
  return {
    images: existingIds.length,
    added: [...addSet],
    removed: [...removeSet],
    linksAdded,
    linksRemoved,
  };
}

/* ------------------------------------------------------------------ */
/* Hide / unhide                                                        */
/* ------------------------------------------------------------------ */

export function setImagesHidden(ids, hidden = true) {
  const cleanIds = normalizeIds(ids);
  if (cleanIds.length === 0) throw httpError(400, '请先选择图片');
  const images = store.getImagesByIds(cleanIds);
  if (images.length === 0) throw httpError(404, '所选图片不存在');

  let updated = 0;
  store.transaction(() => {
    for (const img of images) updated += store.setImageHidden(img.id, hidden);
  });

  broadcast('library', { reason: hidden ? 'hide' : 'unhide' });
  return { updated, hidden: Boolean(hidden) };
}

/* ------------------------------------------------------------------ */
/* Copy / Move                                                         */
/* ------------------------------------------------------------------ */

async function resolveDestination(rawDest) {
  const input = normalizePathInput(rawDest);
  if (!input) throw httpError(400, '请选择目标文件夹');
  let real;
  try {
    real = await fs.realpath(input);
  } catch {
    throw httpError(404, '目标文件夹不存在或无法访问');
  }
  let stat;
  try {
    stat = await fs.stat(real);
  } catch {
    throw httpError(404, '目标文件夹无法访问');
  }
  if (!stat.isDirectory()) throw httpError(400, '目标路径不是文件夹');
  return real;
}

async function uniqueDestination(dir, filename) {
  const ext = path.extname(filename);
  const base = ext ? filename.slice(0, -ext.length) : filename;
  for (let i = 0; i < 10000; i += 1) {
    const name = i === 0 ? filename : `${base} (${i})${ext}`;
    const candidate = path.join(dir, name);
    try {
      await fs.access(candidate);
    } catch {
      return { path: candidate, name, renamed: i > 0 };
    }
  }
  throw httpError(409, `无法为 ${filename} 生成不重复的文件名`);
}

function findContainingFolder(filePath, folders) {
  let best = null;
  for (const folder of folders) {
    if (isSameOrInside(folder.path, filePath)) {
      if (!best || folder.path.length > best.path.length) best = folder;
    }
  }
  return best;
}

function errorMessage(err) {
  const code = err?.code;
  if (code === 'ENOENT') return '文件不存在';
  if (code === 'EACCES' || code === 'EPERM') return '没有权限访问该文件';
  if (code === 'EBUSY') return '文件正在被其他程序使用';
  if (code === 'ENOSPC') return '磁盘空间不足';
  return String(err?.message || err || '操作失败');
}

async function copyOne(source, destDir, filename) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const target = await uniqueDestination(destDir, filename);
    try {
      const stat = await fs.stat(source);
      await fs.copyFile(source, target.path, fsConstants.COPYFILE_EXCL);
      try {
        await fs.utimes(target.path, stat.atime, stat.mtime);
      } catch {
        /* timestamps are best-effort */
      }
      return target;
    } catch (err) {
      if (err?.code === 'EEXIST') continue;
      throw err;
    }
  }
  throw httpError(409, '目标文件已存在');
}

export async function copyImages(ids, rawDest) {
  const dest = await resolveDestination(rawDest);
  const cleanIds = normalizeIds(ids);
  const images = store.getImagesByIds(cleanIds);
  if (images.length === 0) throw httpError(400, '请先选择图片');
  const order = new Map(cleanIds.map((id, index) => [id, index]));
  images.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));

  const copied = [];
  const failed = [];
  let renamed = 0;
  for (const img of images) {
    try {
      const result = await copyOne(img.path, dest, img.filename);
      if (result.renamed) renamed += 1;
      copied.push({ id: img.id, source: img.path, destination: result.path });
    } catch (err) {
      failed.push({ id: img.id, filename: img.filename, error: errorMessage(err) });
    }
  }

  const folders = store.getFolders();
  const roots = new Map();
  for (const item of copied) {
    const root = findContainingFolder(item.destination, folders);
    if (root) roots.set(root.id, root);
  }
  for (const root of roots.values()) {
    await scanFolder(root.id);
  }

  broadcast('library', { reason: 'copy' });
  return {
    copied: copied.length,
    failed,
    renamed,
    destination: dest,
    insideLibrary: roots.size > 0,
  };
}

export async function moveImages(ids, rawDest) {
  const dest = await resolveDestination(rawDest);
  const cleanIds = normalizeIds(ids);
  const images = store.getImagesByIds(cleanIds);
  if (images.length === 0) throw httpError(400, '请先选择图片');
  const order = new Map(cleanIds.map((id, index) => [id, index]));
  images.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));

  const moved = [];
  const failed = [];
  let skipped = 0;
  let renamed = 0;

  for (const img of images) {
    if (pathKey(path.dirname(img.path)) === pathKey(dest)) {
      skipped += 1;
      continue;
    }
    try {
      const target = await uniqueDestination(dest, img.filename);
      let stat;
      try {
        stat = await fs.stat(img.path);
      } catch (err) {
        throw err;
      }
      try {
        await fs.rename(img.path, target.path);
      } catch (err) {
        if (err?.code !== 'EXDEV') throw err;
        await fs.copyFile(img.path, target.path, fsConstants.COPYFILE_EXCL);
        try {
          await fs.utimes(target.path, stat.atime, stat.mtime);
        } catch {
          /* ignore */
        }
        await fs.unlink(img.path);
      }
      if (target.renamed) renamed += 1;
      moved.push({ img, destination: target.path });
    } catch (err) {
      failed.push({ id: img.id, filename: img.filename, error: errorMessage(err) });
    }
  }

  const removedIds = [];
  const affectedRoots = new Set();
  if (moved.length > 0) {
    const folders = store.getFolders();
    const updateStmt = store.db.prepare('UPDATE images SET folder_id = ?, path = ?, rel_dir = ?, filename = ?, ext = ? WHERE id = ?');
    const deleteStmt = store.db.prepare('DELETE FROM images WHERE id = ?');
    store.transaction(() => {
      for (const item of moved) {
        const root = findContainingFolder(item.destination, folders);
        if (root) {
          const filename = path.basename(item.destination);
          const relDir = toPosix(path.relative(root.path, path.dirname(item.destination)));
          updateStmt.run(root.id, item.destination, relDir, filename, extOf(filename), item.img.id);
          affectedRoots.add(root.id);
        } else {
          deleteStmt.run(item.img.id);
          removedIds.push(item.img.id);
        }
      }
    });
    for (const rootId of affectedRoots) {
      await scanFolder(rootId);
    }
    await Promise.all(removedIds.map((id) => removeImageCache(id).catch(() => {})));
  }

  broadcast('library', { reason: 'move' });
  return {
    moved: moved.length,
    skipped,
    failed,
    renamed,
    destination: dest,
    insideLibrary: moved.some((item) => findContainingFolder(item.destination, store.getFolders())),
  };
}

/* ------------------------------------------------------------------ */
/* Delete (recycle bin on Windows, app-managed trash elsewhere)         */
/* ------------------------------------------------------------------ */

function runProcess(command, args, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      reject(err);
      return;
    }
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      reject(new Error('操作超时'));
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(stderr.trim() || `PowerShell 退出码 ${code}`));
    });
  });
}

async function trashViaWindowsRecycleBin(paths) {
  const requestFile = path.join(APP_TRASH_DIR, `.recycle-request-${process.pid}-${Date.now()}.json`);
  await fs.mkdir(APP_TRASH_DIR, { recursive: true });
  await fs.writeFile(requestFile, JSON.stringify(paths), 'utf8');
  const escapedRequest = requestFile.replace(/'/g, "''");
  const script = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName Microsoft.VisualBasic
$items = Get-Content -LiteralPath '${escapedRequest}' -Raw -Encoding UTF8 | ConvertFrom-Json
$out = New-Object System.Collections.ArrayList
foreach ($p in @($items)) {
  try {
    if (-not (Test-Path -LiteralPath $p -PathType Leaf)) {
      [void]$out.Add(@{ ok = $true; missing = $true })
      continue
    }
    [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin, [Microsoft.VisualBasic.FileIO.UICancelOption]::ThrowException)
    [void]$out.Add(@{ ok = $true })
  } catch {
    [void]$out.Add(@{ ok = $false; error = $_.Exception.Message })
  }
}
ConvertTo-Json -InputObject @($out) -Compress
`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  try {
    const { stdout } = await runProcess('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-EncodedCommand',
      encoded,
    ]);
    const text = stdout.replace(/^\uFEFF/, '').trim();
    if (!text) throw new Error('回收站操作没有返回结果');
    const parsed = JSON.parse(text);
    const results = Array.isArray(parsed) ? parsed : [parsed];
    if (results.length !== paths.length) throw new Error('回收站操作返回结果不完整');
    return results;
  } finally {
    fs.rm(requestFile, { force: true }).catch(() => {});
  }
}

async function trashViaAppFolder(paths) {
  const stamp = `${Date.now()}-${process.pid}`;
  const dir = path.join(APP_TRASH_DIR, stamp);
  const results = [];
  let dirReady = false;
  for (const filePath of paths) {
    try {
      await fs.access(filePath);
    } catch {
      results.push({ ok: true, missing: true });
      continue;
    }
    try {
      if (!dirReady) {
        await fs.mkdir(dir, { recursive: true });
        dirReady = true;
      }
      const target = await uniqueDestination(dir, path.basename(filePath));
      await fs.rename(filePath, target.path);
      results.push({ ok: true });
    } catch (err) {
      results.push({ ok: false, error: errorMessage(err) });
    }
  }
  return results;
}

export async function deleteImages(ids) {
  const cleanIds = normalizeIds(ids);
  const images = store.getImagesByIds(cleanIds);
  if (images.length === 0) throw httpError(400, '请先选择图片');

  let results;
  if (process.platform === 'win32') {
    results = await trashViaWindowsRecycleBin(images.map((img) => img.path));
  } else {
    results = await trashViaAppFolder(images.map((img) => img.path));
  }

  const okIds = [];
  const failed = [];
  images.forEach((img, index) => {
    const result = results[index];
    if (result?.ok) okIds.push(img.id);
    else failed.push({ id: img.id, filename: img.filename, error: result?.error || '删除失败' });
  });

  if (okIds.length > 0) {
    store.deleteImageRecords(okIds);
    await Promise.all(okIds.map((id) => removeImageCache(id).catch(() => {})));
    broadcast('library', { reason: 'delete' });
  }

  return {
    deleted: okIds.length,
    failed,
    recycleBin: process.platform === 'win32',
  };
}
