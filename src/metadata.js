import path from 'node:path';
import sharp from 'sharp';
import exifr from 'exifr';
import { formatLocalDateTime } from './util.js';

/** Extensions indexed by Photo Flow (lower-case, without dot). */
export const IMAGE_EXTS = new Set([
  'jpg',
  'jpeg',
  'jpe',
  'jfif',
  'png',
  'gif',
  'webp',
  'bmp',
  'tif',
  'tiff',
  'avif',
  'heic',
  'heif',
]);

export const MIME_BY_EXT = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jpe: 'image/jpeg',
  jfif: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  avif: 'image/avif',
  heic: 'image/heic',
  heif: 'image/heif',
};

/** Formats modern browsers can render directly in an <img>. Others are transcoded. */
export const BROWSER_SAFE_EXTS = new Set(['jpg', 'jpeg', 'jpe', 'jfif', 'png', 'gif', 'webp', 'bmp', 'avif']);

export function isImageFile(name) {
  const ext = path.extname(name).slice(1).toLowerCase();
  return IMAGE_EXTS.has(ext);
}

export function extOf(name) {
  return path.extname(name).slice(1).toLowerCase();
}

function cleanText(value) {
  if (value == null) return null;
  const text = String(value).replace(/\0/g, '').trim();
  return text || null;
}

function parseExifDate(value) {
  if (value == null) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : formatLocalDateTime(value);
  }
  if (typeof value === 'number') {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : formatLocalDateTime(d);
  }
  const str = String(value).trim();
  const match = str.match(/^(\d{4})[:\-/](\d{2})[:\-/](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!match) return null;
  const [, y, mo, d, h, mi, s = '00'] = match;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  const hour = Number(h);
  const minute = Number(mi);
  const second = Number(s);
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  return `${y}-${mo}-${d}T${h}:${mi}:${s}`;
}

/**
 * Extract dimensions, capture date and a small EXIF summary for an image.
 * Never throws: unreadable metadata degrades gracefully to file mtime / null dimensions.
 */
export async function readImageMetadata(filePath, stat) {
  let width = null;
  let height = null;
  let takenAt = null;
  let takenSource = 'file';
  let exifSummary = null;

  try {
    const meta = await sharp(filePath, { failOn: 'none', animated: false, limitInputPixels: false }).metadata();
    width = meta.autoOrient?.width ?? meta.width ?? null;
    height = meta.autoOrient?.height ?? meta.height ?? null;
  } catch {
    /* unsupported or corrupt image: still index the file */
  }

  try {
    const exif = await exifr.parse(filePath, {
      pick: [
        'DateTimeOriginal',
        'CreateDate',
        'DateTimeDigitized',
        'ModifyDate',
        'Make',
        'Model',
        'LensModel',
        'FNumber',
        'ExposureTime',
        'ISO',
        'ISOSpeedRatings',
        'FocalLength',
        'FocalLengthIn35mmFormat',
        'Software',
      ],
      reviveValues: false,
      translateValues: true,
      silentErrors: true,
    });
    if (exif && typeof exif === 'object') {
      for (const key of ['DateTimeOriginal', 'CreateDate', 'DateTimeDigitized', 'ModifyDate']) {
        const parsed = parseExifDate(exif[key]);
        if (parsed) {
          takenAt = parsed;
          takenSource = 'exif';
          break;
        }
      }
      const summary = {
        make: cleanText(exif.Make),
        model: cleanText(exif.Model),
        lens: cleanText(exif.LensModel),
        fNumber: Number.isFinite(Number(exif.FNumber)) ? Number(exif.FNumber) : null,
        exposureTime: Number.isFinite(Number(exif.ExposureTime)) ? Number(exif.ExposureTime) : null,
        iso: Number.isFinite(Number(exif.ISO ?? exif.ISOSpeedRatings)) ? Number(exif.ISO ?? exif.ISOSpeedRatings) : null,
        focalLength: Number.isFinite(Number(exif.FocalLength)) ? Number(exif.FocalLength) : null,
        focalLength35: Number.isFinite(Number(exif.FocalLengthIn35mmFormat)) ? Number(exif.FocalLengthIn35mmFormat) : null,
        software: cleanText(exif.Software),
      };
      const hasAny = Object.values(summary).some((v) => v !== null && v !== '');
      if (hasAny) exifSummary = summary;
    }
  } catch {
    /* ignore EXIF failures */
  }

  if (!takenAt) {
    takenAt = formatLocalDateTime(stat?.mtime ?? new Date());
    takenSource = 'file';
  }

  return {
    width,
    height,
    taken_at: takenAt,
    taken_source: takenSource,
    exif_json: exifSummary ? JSON.stringify(exifSummary) : null,
  };
}

export function parseExifSummary(json) {
  if (!json) return null;
  try {
    const value = JSON.parse(json);
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

/**
 * Normalise Tesseract output: Chinese OCR often inserts a space between every
 * character; removing those spaces makes Chinese phrase search work properly.
 */
export function normalizeOcrText(raw) {
  const lines = String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[\t ]+/g, ' ').trim())
    .filter(Boolean);

  const cjk = '\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff';
  const cjkPunct = '，。！？；：、（）《》「」『』【】';
  const cleaned = lines.map((line) => {
    let out = line;
    out = out.replace(new RegExp(`([${cjk}]) +(?=[${cjk}])`, 'g'), '$1');
    out = out.replace(new RegExp(`([${cjk}]) +(?=[${cjkPunct}])`, 'g'), '$1');
    out = out.replace(new RegExp(`([${cjkPunct}]) +(?=[${cjk}])`, 'g'), '$1');
    out = out.replace(new RegExp(`([${cjk}]) +(?=[${cjk}])`, 'g'), '$1');
    return out.trim();
  });

  let text = cleaned.join('\n');
  if (text.length > 30000) text = text.slice(0, 30000);
  return text.trim();
}
