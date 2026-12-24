import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import express from 'express';
import * as store from './src/store.js';
import { ensureDataDirs, PUBLIC_DIR, ROOT_DIR, DATA_DIR } from './src/paths.js';
import { addSseClient, closeAllSseClients } from './src/events.js';
import {
  BROWSER_SAFE_EXTS,
  MIME_BY_EXT,
  parseExifSummary,
} from './src/metadata.js';
import {
  startScanner,
  addFolder,
  removeFolder,
  rescanAllFolders,
  closeAllWatchers,
} from './src/scanner.js';
import {
  enqueuePendingOcr,
  retryOcr,
  getOcrSnapshot,
  shutdownOcr,
} from './src/ocr.js';
import { ensureThumb, ensureConverted } from './src/cache.js';
import { listDirectory } from './src/fsbrowser.js';
import {
  createTag,
  deleteTag,
  assignTags,
  copyImages,
  moveImages,
  deleteImages,
  setImagesHidden,
} from './src/operations.js';
import {
  normalizePathInput,
  isSameOrInside,
  pathKey,
  httpError,
  parseId,
} from './src/util.js';

ensureDataDirs();

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function imageUrls(row) {
  const v = row.mtime_ms;
  const safe = BROWSER_SAFE_EXTS.has(row.ext);
  return {
    thumb: `/api/images/${row.id}/thumb?v=${v}`,
    image: safe ? `/api/images/${row.id}/file?v=${v}` : `/api/images/${row.id}/display?v=${v}`,
    file: `/api/images/${row.id}/file?v=${v}`,
    display: `/api/images/${row.id}/display?v=${v}`,
    download: `/api/images/${row.id}/file?download=1`,
  };
}

function makeSnippet(text, tokens, radius = 42) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  const lower = clean.toLowerCase();
  let first = -1;
  let firstLen = 0;
  for (const token of tokens) {
    const idx = lower.indexOf(token.toLowerCase());
    if (idx >= 0 && (first < 0 || idx < first)) {
      first = idx;
      firstLen = token.length;
    }
  }
  if (first < 0) return null;
  const start = Math.max(0, first - radius);
  const end = Math.min(clean.length, first + firstLen + radius);
  return `${start > 0 ? '…' : ''}${clean.slice(start, end)}${end < clean.length ? '…' : ''}`;
}

function tagMap() {
  const map = new Map();
  for (const link of store.getAllImageTagLinks()) {
    if (!map.has(link.image_id)) map.set(link.image_id, []);
    map.get(link.image_id).push({ id: link.id, name: link.name, color: link.color });
  }
  return map;
}

function serializeListItem(row, tagsByImage, tokens) {
  const urls = imageUrls(row);
  const tags = tagsByImage.get(row.id) ?? [];
  const hasOcrText = row.ocr_status === 'done' && row.ocr_text.trim().length > 0;
  let snippet = null;
  if (tokens.length > 0 && row.ocr_text) {
    snippet = makeSnippet(row.ocr_text, tokens);
  }
  return {
    id: row.id,
    folder_id: row.folder_id,
    rel_dir: row.rel_dir,
    filename: row.filename,
    ext: row.ext,
    size: row.size,
    mtime_ms: row.mtime_ms,
    width: row.width,
    height: row.height,
    taken_at: row.taken_at,
    taken_source: row.taken_source,
    ocr_status: row.ocr_status,
    has_ocr_text: hasOcrText,
    hidden: Boolean(row.hidden),
    snippet,
    tags,
    urls,
  };
}

function serializeDetail(row) {
  const folder = store.getFolder(row.folder_id);
  const tags = store.getImageTags(row.id);
  return {
    id: row.id,
    folder_id: row.folder_id,
    folder: folder ? { id: folder.id, name: folder.name, path: folder.path } : null,
    rel_dir: row.rel_dir,
    path: row.path,
    filename: row.filename,
    ext: row.ext,
    size: row.size,
    mtime_ms: row.mtime_ms,
    width: row.width,
    height: row.height,
    taken_at: row.taken_at,
    taken_source: row.taken_source,
    exif: parseExifSummary(row.exif_json),
    ocr_status: row.ocr_status,
    ocr_text: row.ocr_text,
    ocr_error: row.ocr_error,
    ocr_at: row.ocr_at,
    hidden: Boolean(row.hidden),
    created_at: row.created_at,
    tags,
    urls: imageUrls(row),
  };
}

function buildTimeline(rows) {
  const counts = new Map();
  for (const row of rows) {
    const key = String(row.taken_at).slice(0, 7);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .map(([key, count]) => ({
      key,
      year: Number(key.slice(0, 4)),
      month: Number(key.slice(5, 7)),
      count,
    }));
}

function sortTree(nodes) {
  nodes.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true, sensitivity: 'base' }));
  for (const node of nodes) sortTree(node.children);
}

function buildFolders() {
  const folders = store.getFolders();
  const counts = store.getDirCounts();
  const rowsByFolder = new Map();
  for (const row of counts) {
    if (!rowsByFolder.has(row.folder_id)) rowsByFolder.set(row.folder_id, []);
    rowsByFolder.get(row.folder_id).push(row);
  }
  return folders.map((folder) => {
    const root = { name: folder.name, dir: '', count: 0, children: [] };
    const nodes = new Map([['', root]]);
    for (const row of rowsByFolder.get(folder.id) ?? []) {
      const rel = row.rel_dir || '';
      root.count += row.count;
      if (!rel) continue;
      let acc = '';
      let parent = root;
      for (const part of rel.split('/')) {
        acc = acc ? `${acc}/${part}` : part;
        let node = nodes.get(acc);
        if (!node) {
          node = { name: part, dir: acc, count: 0, children: [] };
          nodes.set(acc, node);
          parent.children.push(node);
        }
        node.count += row.count;
        parent = node;
      }
    }
    sortTree(root.children);
    return {
      id: folder.id,
      path: folder.path,
      name: folder.name,
      added_at: folder.added_at,
      last_scanned_at: folder.last_scanned_at,
      scanning: Boolean(folder.scanning),
      scan_error: folder.scan_error,
      count: root.count,
      children: root.children,
    };
  });
}

function parseImageQuery(query) {
  const folderId = parseId(query.folder_id);
  const dir = String(query.dir ?? '');
  const untagged = query.tag_id === 'untagged' || query.untagged === '1';
  const tagId = untagged ? null : parseId(query.tag_id);
  const hidden = query.hidden === '1' || query.hidden === 'true';
  const q = String(query.q ?? '').trim().slice(0, 200);
  const sort = store.normalizeSort(String(query.sort ?? 'newest'));
  return { folderId, dir, tagId, untagged, hidden, q, sort };
}

function placeholderThumbSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="560" height="420" viewBox="0 0 560 420">
  <rect width="560" height="420" fill="#ece8e0"/>
  <g fill="none" stroke="#b8b0a3" stroke-width="7" stroke-linecap="round" stroke-linejoin="round">
    <rect x="196" y="150" width="168" height="128" rx="16"/>
    <circle cx="242" cy="192" r="14"/>
    <path d="M204 258l46-42 32 28 34-38 46 50"/>
  </g>
</svg>`;
}

/* ------------------------------------------------------------------ */
/* SSE                                                                 */
/* ------------------------------------------------------------------ */

app.get('/api/events', (req, res) => {
  addSseClient(req, res);
  const hello = { type: 'hello', stats: store.getStats(), ocr: getOcrSnapshot() };
  res.write(`data: ${JSON.stringify(hello)}\n\n`);
});

/* ------------------------------------------------------------------ */
/* Library state                                                       */
/* ------------------------------------------------------------------ */

app.get('/api/stats', (req, res) => {
  res.json({ ...store.getStats(), ocr: getOcrSnapshot() });
});

app.get('/api/folders', (req, res) => {
  res.json({ folders: buildFolders() });
});

app.post('/api/folders', async (req, res) => {
  const input = normalizePathInput(req.body?.path);
  if (!input) throw httpError(400, '请输入文件夹路径');

  let real;
  try {
    real = await fs.realpath(input);
  } catch {
    throw httpError(404, '文件夹不存在或无法访问');
  }
  const stat = await fs.stat(real);
  if (!stat.isDirectory()) throw httpError(400, '该路径不是文件夹');

  const folders = store.getFolders();
  for (const folder of folders) {
    if (pathKey(folder.path) === pathKey(real)) {
      throw httpError(409, `「${folder.name}」已经在图库中`);
    }
    if (isSameOrInside(folder.path, real)) {
      throw httpError(409, `该文件夹已包含在图库文件夹「${folder.name}」中`);
    }
    if (isSameOrInside(real, folder.path)) {
      throw httpError(409, `该文件夹包含已添加的「${folder.name}」，请先将其移除后再添加`);
    }
  }

  const name = path.basename(real) || real;
  const folder = await addFolder(real, name);
  res.status(201).json({ folder });
});

app.delete('/api/folders/:id', async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) throw httpError(400, '无效的文件夹 ID');
  const result = await removeFolder(id);
  if (!result) throw httpError(404, '文件夹不存在');
  res.json({ ok: true, ...result });
});

app.post('/api/rescan', async (req, res) => {
  const results = await rescanAllFolders();
  res.json({ ok: true, results });
});

/* ------------------------------------------------------------------ */
/* Tags                                                                */
/* ------------------------------------------------------------------ */

app.get('/api/tags', (req, res) => {
  res.json({ tags: store.listTags(), untagged: store.getUntaggedCount() });
});

app.post('/api/tags', (req, res) => {
  const tag = createTag(req.body?.name, req.body?.color);
  res.status(201).json({ tag });
});

app.delete('/api/tags/:id', (req, res) => {
  const id = parseId(req.params.id);
  if (!id) throw httpError(400, '无效的标签 ID');
  const result = deleteTag(id);
  res.json({ ok: true, ...result });
});

/* ------------------------------------------------------------------ */
/* Images                                                              */
/* ------------------------------------------------------------------ */

app.get('/api/images', (req, res) => {
  const { folderId, dir, tagId, untagged, hidden, q, sort } = parseImageQuery(req.query);
  const { rows, tokens } = store.queryImages({ folderId, dir, tagId, untagged, hidden, q, sort });
  const tagsByImage = tagMap();
  const images = rows.map((row) => serializeListItem(row, tagsByImage, tokens));
  res.json({
    images,
    timeline: buildTimeline(rows),
    total: images.length,
    tokens,
    query: {
      folder_id: folderId,
      dir,
      tag_id: tagId,
      untagged,
      hidden,
      q,
      sort,
    },
  });
});

app.get('/api/images/:id', (req, res) => {
  const id = parseId(req.params.id);
  const row = id ? store.getImage(id) : null;
  if (!row) throw httpError(404, '图片不存在或已被移除');
  res.json({ image: serializeDetail(row) });
});

app.get('/api/images/:id/thumb', async (req, res, next) => {
  const id = parseId(req.params.id);
  const row = id ? store.getImage(id) : null;
  if (!row) throw httpError(404, '图片不存在');
  try {
    const file = await ensureThumb(row);
    res.set('Cache-Control', 'public, max-age=31536000, immutable');
    res.type('image/webp');
    res.sendFile(file);
  } catch {
    res.set('Cache-Control', 'no-store');
    res.type('image/svg+xml').send(placeholderThumbSvg());
  }
});

function sendImageFile(res, filePath, mime, next, cacheControl = 'private, max-age=300') {
  res.sendFile(
    filePath,
    { headers: { 'Content-Type': mime, 'Cache-Control': cacheControl } },
    (err) => {
      if (!err) return;
      if (res.headersSent) {
        res.end();
        return;
      }
      if (err.code === 'ENOENT') {
        res.status(404).json({ error: '图片文件已不在磁盘上' });
        return;
      }
      next(err);
    }
  );
}

app.get('/api/images/:id/file', (req, res, next) => {
  const id = parseId(req.params.id);
  const row = id ? store.getImage(id) : null;
  if (!row) throw httpError(404, '图片不存在');
  const mime = MIME_BY_EXT[row.ext] || 'application/octet-stream';
  if (req.query.download === '1') {
    res.download(row.path, row.filename, (err) => {
      if (!err) return;
      if (res.headersSent) {
        res.end();
        return;
      }
      res.status(err.code === 'ENOENT' ? 404 : 500).json({ error: err.code === 'ENOENT' ? '图片文件已不在磁盘上' : '下载失败' });
    });
    return;
  }
  sendImageFile(res, row.path, mime, next);
});

app.get('/api/images/:id/display', async (req, res, next) => {
  const id = parseId(req.params.id);
  const row = id ? store.getImage(id) : null;
  if (!row) throw httpError(404, '图片不存在');
  if (BROWSER_SAFE_EXTS.has(row.ext)) {
    sendImageFile(res, row.path, MIME_BY_EXT[row.ext] || 'application/octet-stream', next);
    return;
  }
  try {
    const file = await ensureConverted(row);
    sendImageFile(res, file, 'image/jpeg', next, 'private, max-age=86400');
  } catch {
    throw httpError(415, '此图片格式暂不支持在浏览器中预览，可下载原图查看');
  }
});

/* ------------------------------------------------------------------ */
/* Batch operations                                                    */
/* ------------------------------------------------------------------ */

app.post('/api/images/batch/tags', (req, res) => {
  const body = req.body ?? {};
  const result = assignTags({
    ids: body.ids,
    addTagIds: body.addTagIds,
    removeTagIds: body.removeTagIds,
    newTagName: body.newTagName,
    newTagColor: body.newTagColor,
  });
  res.json({ ok: true, ...result });
});

app.post('/api/images/batch/copy', async (req, res) => {
  const result = await copyImages(req.body?.ids, req.body?.destination);
  res.json({ ok: true, ...result });
});

app.post('/api/images/batch/move', async (req, res) => {
  const result = await moveImages(req.body?.ids, req.body?.destination);
  res.json({ ok: true, ...result });
});

app.post('/api/images/batch/hide', (req, res) => {
  const raw = req.body?.hidden;
  const hidden = !(raw === false || raw === 0 || raw === '0');
  const result = setImagesHidden(req.body?.ids, hidden);
  res.json({ ok: true, ...result });
});

app.post('/api/images/batch/delete', async (req, res) => {
  const result = await deleteImages(req.body?.ids);
  res.json({ ok: true, ...result });
});

app.post('/api/images/:id/tags', (req, res) => {
  const id = parseId(req.params.id);
  const row = id ? store.getImage(id) : null;
  if (!row) throw httpError(404, '图片不存在');
  const body = req.body ?? {};
  assignTags({
    ids: [id],
    addTagIds: body.addTagIds,
    removeTagIds: body.removeTagIds,
    newTagName: body.newTagName,
    newTagColor: body.newTagColor,
  });
  res.json({ ok: true, tags: store.getImageTags(id) });
});

app.post('/api/images/:id/reocr', (req, res) => {
  const id = parseId(req.params.id);
  const row = id ? store.getImage(id) : null;
  if (!row) throw httpError(404, '图片不存在');
  const result = retryOcr(id);
  res.json(result);
});

/* ------------------------------------------------------------------ */
/* Filesystem browser                                                  */
/* ------------------------------------------------------------------ */

app.get('/api/fs/list', async (req, res) => {
  const listing = await listDirectory(typeof req.query.path === 'string' ? req.query.path : '');
  res.json(listing);
});

/* ------------------------------------------------------------------ */
/* Static frontend                                                     */
/* ------------------------------------------------------------------ */

app.use(express.static(PUBLIC_DIR, { index: 'index.html', extensions: ['html'] }));
app.get('/viewer', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'viewer.html'));
});

app.use('/api', (req, res) => {
  res.status(404).json({ error: '接口不存在' });
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = Number(err?.status || err?.statusCode) || 500;
  if (status >= 500) console.error('[server]', err);
  let message = err?.message || '服务器内部错误';
  if (err?.type === 'entity.parse.failed') message = '请求数据格式有误';
  if (err?.type === 'entity.too.large') message = '请求数据过大';
  res.status(status).json({ error: message });
});

/* ------------------------------------------------------------------ */
/* Startup                                                             */
/* ------------------------------------------------------------------ */

function tryListen(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}

async function listenWithFallback(basePort) {
  for (let port = basePort; port < basePort + 30; port += 1) {
    const server = http.createServer(app);
    try {
      await tryListen(server, port);
      return { server, port };
    } catch (err) {
      server.close();
      if (err?.code !== 'EADDRINUSE') throw err;
    }
  }
  throw new Error(`端口 ${basePort}-${basePort + 29} 均被占用，请设置环境变量 PORT 指定其他端口`);
}

function openBrowser(url) {
  try {
    let child;
    if (process.platform === 'win32') {
      child = spawn('cmd.exe', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true });
    } else if (process.platform === 'darwin') {
      child = spawn('open', [url], { detached: true, stdio: 'ignore' });
    } else {
      child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
    }
    child.on('error', () => {});
    child.unref();
  } catch {
    /* opening the browser is optional */
  }
}

function parseArgs(argv) {
  const args = { open: false, port: Number(process.env.PORT) || 3210 };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--open') args.open = true;
    else if (arg === '--no-open') args.open = false;
    else if (arg === '--port' && argv[i + 1]) {
      args.port = Number(argv[i + 1]) || args.port;
      i += 1;
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { server, port } = await listenWithFallback(args.port);
  const url = `http://127.0.0.1:${port}`;

  store.resetStuckOcr();
  startScanner();
  enqueuePendingOcr();

  console.log('');
  console.log('  Photo Flow 已启动');
  console.log(`  打开浏览器访问  ${url}`);
  console.log(`  数据目录        ${DATA_DIR}`);
  console.log(`  项目目录        ${ROOT_DIR}`);
  console.log('  按 Ctrl+C 停止服务');
  console.log('');

  if (args.open) openBrowser(url);

  let closing = false;
  const shutdown = async (signal) => {
    if (closing) return;
    closing = true;
    console.log(`\n正在停止 Photo Flow (${signal})...`);
    closeAllSseClients();
    closeAllWatchers();
    try {
      await shutdownOcr();
    } catch {
      /* ignore */
    }
    server.close(() => {
      store.closeDatabase();
      process.exit(0);
    });
    setTimeout(() => {
      store.closeDatabase();
      process.exit(0);
    }, 1500).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Photo Flow 启动失败:', err);
  process.exit(1);
});
