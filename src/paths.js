import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Photo Flow data lives next to the app by default; PHOTOFLOW_DATA_DIR can point it at another disk/folder.
export const DATA_DIR = process.env.PHOTOFLOW_DATA_DIR
  ? path.resolve(process.env.PHOTOFLOW_DATA_DIR)
  : path.join(ROOT_DIR, 'data');
export const THUMB_DIR = path.join(DATA_DIR, 'thumbs');
export const CONVERT_DIR = path.join(DATA_DIR, 'converted');
export const TESS_CACHE_DIR = path.join(DATA_DIR, 'tess-cache');
export const APP_TRASH_DIR = path.join(DATA_DIR, 'trash');
export const DB_PATH = path.join(DATA_DIR, 'photoflow.db');
export const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
export const TESSDATA_DIR = path.join(ROOT_DIR, 'tessdata');

export function ensureDataDirs() {
  for (const dir of [DATA_DIR, THUMB_DIR, CONVERT_DIR, TESS_CACHE_DIR, APP_TRASH_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}
