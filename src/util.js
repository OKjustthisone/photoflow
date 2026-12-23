import path from 'node:path';
import os from 'node:os';

/** Normalize a user supplied folder path (expand ~, strip wrapping quotes). */
export function normalizePathInput(input) {
  let value = String(input ?? '').trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1).trim();
  }
  if (value === '~') value = os.homedir();
  else if (value.startsWith('~/') || value.startsWith('~\\')) value = path.join(os.homedir(), value.slice(2));
  if (!value) return '';
  return path.resolve(value);
}

/** Case-insensitive comparison key on Windows. */
export function pathKey(p) {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** True when child is parent itself or nested inside parent. */
export function isSameOrInside(parent, child) {
  const rel = path.relative(pathKey(parent), pathKey(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function toPosix(p) {
  return p.split(path.sep).join('/');
}

export function nowIso() {
  return new Date().toISOString();
}

/** Local-time ISO-like string without timezone: YYYY-MM-DDTHH:mm:ss */
export function formatLocalDateTime(date) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '1970-01-01T00:00:00';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, (m) => `\\${m}`);
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function parseId(value) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function safeArray(value) {
  return Array.isArray(value) ? value : [];
}

export function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}
