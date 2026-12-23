import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import * as store from './store.js';
import { normalizePathInput, isSameOrInside, pathKey } from './util.js';

const SKIP_BROWSER = new Set([
  'node_modules',
  '$RECYCLE.BIN',
  'System Volume Information',
  'Config.Msi',
  'Recovery',
  '$WinREAgent',
  'PerfLogs',
  'MSOCache',
]);

let driveCache = { at: 0, drives: [] };

async function pathExists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function getDrives() {
  if (process.platform !== 'win32') {
    return [{ id: 'root', label: '根目录 /', path: path.parse(process.cwd()).root, icon: 'drive' }];
  }
  if (Date.now() - driveCache.at < 60000 && driveCache.drives.length > 0) return driveCache.drives;
  const letters = 'CDEFGHIJKLMNOPQRSTUVWXYZAB'.split('');
  const checks = await Promise.all(
    letters.map(async (letter) => {
      const root = `${letter}:\\`;
      try {
        await fs.access(root);
        return root;
      } catch {
        return null;
      }
    })
  );
  const drives = checks.filter(Boolean).map((root) => {
    const letter = root.slice(0, 2);
    return { id: `drive-${letter}`, label: `${letter === 'C:' ? '系统盘' : '磁盘'} (${letter})`, path: root, icon: 'drive' };
  });
  driveCache = { at: Date.now(), drives };
  return drives;
}

export async function getQuickLocations() {
  const home = os.homedir();
  const candidates = [
    { id: 'home', label: '主目录', path: home, icon: 'home' },
    { id: 'pictures', label: '图片', path: path.join(home, 'Pictures'), icon: 'image' },
    { id: 'desktop', label: '桌面', path: path.join(home, 'Desktop'), icon: 'monitor' },
    { id: 'downloads', label: '下载', path: path.join(home, 'Downloads'), icon: 'download' },
    { id: 'documents', label: '文档', path: path.join(home, 'Documents'), icon: 'file' },
  ];
  const existing = [];
  const seen = new Set();
  for (const item of candidates) {
    if (seen.has(pathKey(item.path))) continue;
    if (await pathExists(item.path)) {
      seen.add(pathKey(item.path));
      existing.push(item);
    }
  }
  const drives = await getDrives();
  for (const drive of drives) {
    if (seen.has(pathKey(drive.path))) continue;
    seen.add(pathKey(drive.path));
    existing.push(drive);
  }
  return existing;
}

export async function listDirectory(rawPath) {
  const input = normalizePathInput(rawPath) || os.homedir();
  let resolved;
  try {
    resolved = await fs.realpath(input);
  } catch {
    const err = new Error('无法访问该文件夹，请检查路径是否存在');
    err.status = 404;
    throw err;
  }

  let stat;
  try {
    stat = await fs.stat(resolved);
  } catch {
    const err = new Error('无法访问该文件夹');
    err.status = 404;
    throw err;
  }
  if (!stat.isDirectory()) {
    const err = new Error('该路径不是文件夹');
    err.status = 400;
    throw err;
  }

  let entries = [];
  try {
    entries = await fs.readdir(resolved, { withFileTypes: true });
  } catch {
    const err = new Error('没有权限读取该文件夹');
    err.status = 403;
    throw err;
  }

  const dirs = entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && !SKIP_BROWSER.has(entry.name))
    .map((entry) => ({ name: entry.name, path: path.join(resolved, entry.name) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true, sensitivity: 'base' }));

  const limit = 1500;
  const truncated = dirs.length > limit;
  const parent = path.dirname(resolved);
  const folders = store.getFolders();
  const libraryRoot = folders.find((folder) => pathKey(folder.path) === pathKey(resolved)) ?? null;
  // inLibrary: the current folder is a library root itself or lives inside one (copy/move target stays indexed).
  const inLibrary = folders.some((folder) => isSameOrInside(folder.path, resolved));
  // containsLibrary: the current folder is a library root or one of its ancestors (cannot be added as a new library folder).
  const containsLibrary = folders.some((folder) => isSameOrInside(resolved, folder.path));

  return {
    path: resolved,
    parent: parent !== resolved ? parent : null,
    dirs: dirs.slice(0, limit),
    truncated,
    quick: await getQuickLocations(),
    inLibrary,
    containsLibrary,
    libraryRoot: libraryRoot ? { id: libraryRoot.id, name: libraryRoot.name } : null,
  };
}
