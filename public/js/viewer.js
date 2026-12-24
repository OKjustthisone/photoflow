import { api } from './api.js';
import {
  icon,
  escapeHtml,
  formatBytes,
  formatDateLong,
  formatDateTimeShort,
  formatExposure,
  TAG_COLORS,
  clamp,
} from './ui.js';

const $ = (id) => document.getElementById(id);

const els = {
  back: $('vBack'),
  title: $('vTitle'),
  counter: $('vCounter'),
  ocrToggle: $('vOcrToggle'),
  infoToggle: $('vInfoToggle'),
  viewport: $('vViewport'),
  image: $('vImage'),
  boot: $('vBoot'),
  loader: $('vLoader'),
  error: $('vError'),
  errorIcon: $('vErrorIcon'),
  errorTitle: $('vErrorTitle'),
  errorText: $('vErrorText'),
  errorActions: $('vErrorActions'),
  prev: $('vPrev'),
  next: $('vNext'),
  toolbar: $('vToolbar'),
  zoomLabel: $('vZoomLabel'),
  fullscreen: $('vFullscreen'),
  hint: $('vHint'),
  filmstrip: $('vFilmstrip'),
  filmTrack: $('vFilmTrack'),
  panel: $('vPanel'),
  panelBody: document.querySelector('#vPanel .v-panel-body'),
  panelClose: $('vPanelClose'),
  panelTabs: document.querySelector('#vPanel .v-tabs'),
  ocrSection: $('vOcrSection'),
  infoSection: $('vInfoSection'),
  quickTags: $('vQuickTags'),
  toastRoot: $('vToastRoot'),
};

const SORTS = new Set(['newest', 'oldest', 'name', 'name_desc', 'added']);
const MAX_ZOOM = 16;
const FILM_RADIUS = 20;

const ctx = { folder_id: null, dir: '', tag_id: null, hidden: false, q: '', sort: '' };

const state = {
  items: [],
  index: -1,
  initialId: 0,
  detail: null,
  detailId: null,
  detailError: null,
  detailSeq: 0,
  allTags: [],
  panelOpen: window.innerWidth >= 1080,
  panelTab: 'info',
  imageReady: false,
  imageToken: 0,
  ocrPollTimer: null,
  natW: 0,
  natH: 0,
  transform: { zoom: 1, tx: 0, ty: 0, rot: 0, fitRatio: 1, baseW: 0, baseH: 0 },
  dragging: null,
  animateTimer: null,
  touched: false,
  booted: false,
  quickCreating: false,
  quickDraft: '',
  quickSubmitting: false,
  quickBusy: new Set(),
};

/* ------------------------------------------------------------------ */
/* URL context                                                         */
/* ------------------------------------------------------------------ */

function parseContext() {
  const params = new URLSearchParams(window.location.search);
  const rawId = Number(params.get('id'));
  state.initialId = Number.isInteger(rawId) && rawId > 0 ? rawId : 0;

  ctx.hidden = params.get('hidden') === '1';
  ctx.folder_id = null;
  ctx.dir = '';
  ctx.tag_id = null;
  if (ctx.hidden) {
    // The hidden-photos view is a standalone scope; folder / tag filters do not apply.
    ctx.q = String(params.get('q') || '').trim().slice(0, 200);
  } else {
    const folderId = Number(params.get('folder_id'));
    ctx.folder_id = Number.isInteger(folderId) && folderId > 0 ? folderId : null;

    ctx.dir = String(params.get('dir') || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!ctx.folder_id) ctx.dir = '';

    const rawTag = params.get('tag_id');
    if (rawTag === 'untagged') ctx.tag_id = 'untagged';
    else {
      const tagId = Number(rawTag);
      ctx.tag_id = Number.isInteger(tagId) && tagId > 0 ? tagId : null;
    }

    ctx.q = String(params.get('q') || '').trim().slice(0, 200);
  }
  const sort = params.get('sort');
  ctx.sort = SORTS.has(sort) ? sort : '';
}

function galleryUrl() {
  const params = new URLSearchParams();
  if (ctx.hidden) {
    params.set('hidden', '1');
  } else {
    if (ctx.folder_id) {
      params.set('folder', String(ctx.folder_id));
      if (ctx.dir) params.set('dir', ctx.dir);
    }
    if (ctx.tag_id != null) params.set('tag', String(ctx.tag_id));
  }
  if (ctx.q) params.set('q', ctx.q);
  if (ctx.sort && ctx.sort !== 'newest') params.set('sort', ctx.sort);
  const qs = params.toString();
  return qs ? `/?${qs}` : '/';
}

function goBack() {
  const fallback = galleryUrl();
  try {
    window.close();
  } catch {
    /* ignore */
  }
  window.setTimeout(() => {
    if (!window.closed) window.location.href = fallback;
  }, 160);
}

/* ------------------------------------------------------------------ */
/* Toasts                                                              */
/* ------------------------------------------------------------------ */

function vToast(message, type = 'success', detail = '') {
  if (!els.toastRoot) return;
  const iconName = type === 'error' ? 'warning' : type === 'info' ? 'info' : 'check-circle';
  const el = document.createElement('div');
  el.className = `v-toast ${type}`;
  el.innerHTML = `
    ${icon(iconName)}
    <div>
      <div class="v-toast-title">${escapeHtml(message)}</div>
      ${detail ? `<div class="v-toast-detail">${escapeHtml(detail)}</div>` : ''}
    </div>`;
  els.toastRoot.appendChild(el);
  while (els.toastRoot.children.length > 4) els.toastRoot.firstElementChild?.remove();
  const dismiss = () => {
    if (!el.isConnected) return;
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 230);
  };
  const timer = setTimeout(dismiss, type === 'error' ? 5600 : 3600);
  el.addEventListener('click', () => {
    clearTimeout(timer);
    dismiss();
  });
}

/* ------------------------------------------------------------------ */
/* Current item helpers                                                */
/* ------------------------------------------------------------------ */

function currentItem() {
  return state.items[state.index] || null;
}

function detailToList(detail) {
  const text = String(detail.ocr_text || '');
  return {
    id: detail.id,
    folder_id: detail.folder_id,
    rel_dir: detail.rel_dir,
    filename: detail.filename,
    ext: detail.ext,
    size: detail.size,
    mtime_ms: detail.mtime_ms,
    width: detail.width,
    height: detail.height,
    taken_at: detail.taken_at,
    taken_source: detail.taken_source,
    ocr_status: detail.ocr_status,
    has_ocr_text: detail.ocr_status === 'done' && text.trim().length > 0,
    hidden: Boolean(detail.hidden),
    snippet: null,
    tags: detail.tags || [],
    urls: detail.urls,
  };
}

/* ------------------------------------------------------------------ */
/* Boot / fatal states                                                 */
/* ------------------------------------------------------------------ */

function hideStageOverlays() {
  els.boot.hidden = true;
  els.loader.hidden = true;
  els.error.hidden = true;
}

function showFatal(title, text, actions = []) {
  hideStageOverlays();
  clearOcrPoll();
  els.image.hidden = true;
  els.image.classList.remove('ready');
  els.toolbar.hidden = true;
  els.prev.hidden = true;
  els.next.hidden = true;
  els.filmstrip.hidden = true;
  els.hint.hidden = true;
  els.panel.hidden = true;
  els.ocrToggle.disabled = true;
  els.infoToggle.disabled = true;
  els.quickTags.hidden = true;
  els.quickTags.innerHTML = '';
  clearQuickTagState();
  updatePanelUi();
  els.title.textContent = 'Photo Flow';
  els.title.title = '';
  els.counter.textContent = '';
  els.errorIcon.innerHTML = icon('image');
  els.errorTitle.textContent = title;
  els.errorText.textContent = text || '';
  els.errorActions.innerHTML = actions.map((a) => {
    const cls = a.primary ? 'v-btn primary' : 'v-btn';
    return `<button class="${cls}" type="button" data-action="${escapeHtml(a.action)}">${a.icon ? icon(a.icon) : ''}${escapeHtml(a.label)}</button>`;
  }).join('');
  els.error.hidden = false;
}

async function boot() {
  clearOcrPoll();
  state.booted = false;
  state.items = [];
  state.index = -1;
  state.detail = null;
  state.detailId = null;
  state.detailError = null;
  hideStageOverlays();
  els.boot.hidden = false;
  els.image.hidden = true;
  els.image.classList.remove('ready');
  els.toolbar.hidden = true;
  els.prev.hidden = true;
  els.next.hidden = true;
  els.filmstrip.hidden = true;
  els.hint.hidden = true;
  els.panel.hidden = true;
  els.ocrToggle.disabled = false;
  els.infoToggle.disabled = false;
  els.quickTags.hidden = true;
  els.quickTags.innerHTML = '';
  clearQuickTagState();
  updatePanelUi();
  els.title.textContent = 'Photo Flow';
  els.counter.textContent = '';
  document.title = '查看照片 · Photo Flow';

  if (!state.initialId) {
    showFatal('缺少图片编号', '请从图库中点击一张照片来打开查看器。', [
      { action: 'back', label: '返回图库', icon: 'arrow-left', primary: true },
    ]);
    return;
  }

  const params = {};
  if (ctx.hidden) params.hidden = 1;
  else {
    if (ctx.folder_id) params.folder_id = ctx.folder_id;
    if (ctx.dir) params.dir = ctx.dir;
    if (ctx.tag_id != null) params.tag_id = ctx.tag_id;
  }
  if (ctx.q) params.q = ctx.q;
  if (ctx.sort) params.sort = ctx.sort;

  let list = null;
  try {
    const data = await api.images(params);
    list = Array.isArray(data.images) ? data.images : [];
  } catch {
    list = null;
  }

  let index = list ? list.findIndex((item) => item.id === state.initialId) : -1;
  if (list && index >= 0) {
    state.items = list;
    state.index = index;
  } else {
    try {
      const detail = await api.image(state.initialId);
      const item = detailToList(detail.image);
      state.items = [item];
      state.index = 0;
    } catch (err) {
      const message = list === null
        ? '无法连接到 Photo Flow 服务，请确认服务仍在运行后重试。'
        : (err?.message || '这张图片可能已经被删除或移动。');
      const actions = [];
      if (list === null) actions.push({ action: 'retry', label: '重试', icon: 'refresh', primary: true });
      actions.push({ action: 'back', label: '返回图库', icon: 'arrow-left', primary: list !== null });
      showFatal('无法打开这张图片', message, actions);
      return;
    }
  }

  try {
    const tagsRes = await api.tags();
    state.allTags = Array.isArray(tagsRes.tags) ? tagsRes.tags : [];
  } catch {
    state.allTags = [];
  }

  state.booted = true;
  activateIndex(state.index, { initial: true });
}

/* ------------------------------------------------------------------ */
/* Index navigation & loading                                          */
/* ------------------------------------------------------------------ */

function clearDetailState() {
  state.detail = null;
  state.detailId = null;
  state.detailError = null;
  state.detailSeq += 1;
  clearOcrPoll();
}

function updateHeaderForCurrent() {
  const item = currentItem();
  if (!item) return;
  els.title.textContent = item.filename;
  els.title.title = item.filename;
  els.counter.textContent = `${state.index + 1} / ${state.items.length}`;
  document.title = `${item.filename} · Photo Flow`;
}

function updateNav() {
  const total = state.items.length;
  els.prev.hidden = total <= 1;
  els.next.hidden = total <= 1;
  els.prev.disabled = state.index <= 0;
  els.next.disabled = state.index >= total - 1;
}

function activateIndex(index, { initial = false } = {}) {
  if (index < 0 || index >= state.items.length) return;
  if (!initial && index === state.index) return;
  state.index = index;
  clearQuickTagState();
  updateHeaderForCurrent();
  updateNav();
  renderFilmstrip();
  if (!initial && els.panelBody) els.panelBody.scrollTop = 0;

  clearDetailState();
  if (state.booted) renderPanel();
  loadCurrentImage();
  loadDetail(state.items[index].id);
  preloadNeighbors();

  if (initial) {
    els.panel.hidden = !state.panelOpen;
    updatePanelUi();
  }
}

function goRelative(delta) {
  const next = state.index + delta;
  if (next < 0 || next >= state.items.length) return;
  activateIndex(next);
}

function preloadNeighbors() {
  for (const offset of [-2, -1, 1, 2]) {
    const item = state.items[state.index + offset];
    if (!item) continue;
    const img = new Image();
    img.decoding = 'async';
    img.src = item.urls.image;
  }
}

function resetTransformState() {
  state.transform = { zoom: 1, tx: 0, ty: 0, rot: 0, fitRatio: 1, baseW: 0, baseH: 0 };
  state.natW = 0;
  state.natH = 0;
  state.dragging = null;
  els.viewport.classList.remove('animate', 'dragging', 'grabbing', 'grabbable');
}

function loadCurrentImage() {
  const item = currentItem();
  if (!item) return;
  const token = ++state.imageToken;
  state.imageReady = false;
  resetTransformState();
  els.viewport.classList.remove('touched');
  state.touched = false;
  hideStageOverlays();
  els.image.classList.remove('ready');
  els.image.hidden = true;
  els.loader.hidden = false;
  els.toolbar.hidden = true;
  els.hint.hidden = true;

  els.image.onload = () => {
    if (token !== state.imageToken) return;
    onImageLoaded();
  };
  els.image.onerror = () => {
    if (token !== state.imageToken) return;
    onImageError();
  };
  els.image.alt = item.filename;
  els.image.src = item.urls.image;
}

function onImageError() {
  const item = currentItem();
  state.imageReady = false;
  els.loader.hidden = true;
  els.image.hidden = true;
  els.image.classList.remove('ready');
  els.toolbar.hidden = true;
  els.hint.hidden = true;
  els.errorIcon.innerHTML = icon('image');
  els.errorTitle.textContent = '无法加载这张图片';
  els.errorText.textContent = '图片文件可能已被移动或删除，或者这种格式暂时无法在浏览器中显示。可以重试，或下载原图到本地查看。';
  els.errorActions.innerHTML = `
    <button class="v-btn primary" type="button" data-action="retry-image">${icon('refresh')}重试</button>
    ${item ? `<a class="v-btn" href="${escapeHtml(item.urls.download)}" download>${icon('download')}下载原图</a>` : ''}
    <button class="v-btn ghost" type="button" data-action="back">${icon('arrow-left')}返回图库</button>`;
  els.error.hidden = false;
}

function onImageLoaded() {
  const img = els.image;
  state.natW = img.naturalWidth || 1;
  state.natH = img.naturalHeight || 1;
  state.imageReady = true;
  state.transform.zoom = 1;
  state.transform.tx = 0;
  state.transform.ty = 0;
  state.transform.rot = 0;
  els.loader.hidden = true;
  els.error.hidden = true;
  els.image.hidden = false;
  computeFit(false);
  els.toolbar.hidden = false;
  els.hint.hidden = false;
  updateViewportClasses();
  updateZoomLabel();
  requestAnimationFrame(() => {
    if (!state.imageReady) return;
    els.image.classList.add('ready');
  });
}

/* ------------------------------------------------------------------ */
/* Zoom / pan / rotate                                                 */
/* ------------------------------------------------------------------ */

function computeFit(animate = false) {
  const t = state.transform;
  if (!state.imageReady || !state.natW || !state.natH) return;
  const vw = els.viewport.clientWidth || 1;
  const vh = els.viewport.clientHeight || 1;
  const pad = Math.min(46, Math.max(16, Math.min(vw, vh) * 0.06));
  const availW = Math.max(60, vw - pad * 2);
  const availH = Math.max(60, vh - pad * 2);
  const odd = Math.abs(t.rot % 180) === 90;
  const effW = odd ? state.natH : state.natW;
  const effH = odd ? state.natW : state.natH;
  let ratio = Math.min(availW / effW, availH / effH, 1);
  if (!Number.isFinite(ratio) || ratio <= 0) ratio = 1;
  t.fitRatio = ratio;
  t.baseW = state.natW * ratio;
  t.baseH = state.natH * ratio;
  els.image.style.width = `${t.baseW}px`;
  els.image.style.height = `${t.baseH}px`;
  clampPan();
  applyTransform(animate);
  updateZoomLabel();
  updateViewportClasses();
}

function applyTransform(animate = false) {
  const t = state.transform;
  if (animate) {
    els.viewport.classList.add('animate');
    clearTimeout(state.animateTimer);
    state.animateTimer = window.setTimeout(() => {
      els.viewport.classList.remove('animate');
    }, 260);
  }
  els.image.style.transform = `translate(-50%, -50%) translate(${t.tx}px, ${t.ty}px) scale(${t.zoom}) rotate(${t.rot}deg)`;
}

function clampPan() {
  const t = state.transform;
  const vw = els.viewport.clientWidth || 1;
  const vh = els.viewport.clientHeight || 1;
  const odd = Math.abs(t.rot % 180) === 90;
  const dw = (odd ? t.baseH : t.baseW) * t.zoom;
  const dh = (odd ? t.baseW : t.baseH) * t.zoom;
  const maxTx = Math.max(0, (dw - vw) / 2);
  const maxTy = Math.max(0, (dh - vh) / 2);
  t.tx = clamp(t.tx, -maxTx, maxTx);
  t.ty = clamp(t.ty, -maxTy, maxTy);
}

function updateViewportClasses() {
  const canPan = state.imageReady && state.transform.zoom > 1.001;
  els.viewport.classList.toggle('grabbable', canPan && !state.dragging);
}

function updateZoomLabel() {
  const t = state.transform;
  const pct = Math.round(t.zoom * t.fitRatio * 100);
  els.zoomLabel.textContent = `${pct}%`;
  els.zoomLabel.title = `当前显示比例 ${pct}%（点击适应窗口）`;
  const zoomOutBtn = els.toolbar.querySelector('[data-act="zoom-out"]');
  if (zoomOutBtn) zoomOutBtn.disabled = t.zoom <= 1.001;
  const zoomInBtn = els.toolbar.querySelector('[data-act="zoom-in"]');
  if (zoomInBtn) zoomInBtn.disabled = t.zoom >= MAX_ZOOM - 0.001;
}

function markTouched() {
  if (state.touched) return;
  state.touched = true;
  els.viewport.classList.add('touched');
}

function zoomAt(newZoom, clientX, clientY) {
  if (!state.imageReady) return;
  const t = state.transform;
  const nz = clamp(newZoom, 1, MAX_ZOOM);
  if (Math.abs(nz - t.zoom) < 0.0005) return;
  const rect = els.viewport.getBoundingClientRect();
  const cx = clientX - rect.left - rect.width / 2;
  const cy = clientY - rect.top - rect.height / 2;
  const ratio = nz / t.zoom;
  t.tx = cx - (cx - t.tx) * ratio;
  t.ty = cy - (cy - t.ty) * ratio;
  t.zoom = nz;
  clampPan();
  applyTransform(true);
  updateViewportClasses();
  updateZoomLabel();
  markTouched();
}

function zoomCenter(newZoom) {
  const rect = els.viewport.getBoundingClientRect();
  zoomAt(newZoom, rect.left + rect.width / 2, rect.top + rect.height / 2);
}

function zoomStep(direction) {
  if (!state.imageReady) return;
  const factor = direction > 0 ? 1.25 : 0.8;
  zoomCenter(state.transform.zoom * factor);
}

function fitToView() {
  if (!state.imageReady) return;
  const t = state.transform;
  t.zoom = 1;
  t.tx = 0;
  t.ty = 0;
  computeFit(true);
  markTouched();
}

function actualSize() {
  if (!state.imageReady) return;
  const t = state.transform;
  const target = clamp(1 / t.fitRatio, 1, MAX_ZOOM);
  t.zoom = target;
  t.tx = 0;
  t.ty = 0;
  clampPan();
  applyTransform(true);
  updateViewportClasses();
  updateZoomLabel();
  markTouched();
}

function rotate(delta) {
  if (!state.imageReady) return;
  const t = state.transform;
  t.rot = ((t.rot + delta) % 360 + 360) % 360;
  t.tx = 0;
  t.ty = 0;
  computeFit(true);
  markTouched();
}

function toggleFullscreen() {
  if (!currentItem()) return;
  if (document.fullscreenElement) {
    document.exitFullscreen?.().catch(() => {});
  } else if (document.documentElement.requestFullscreen) {
    document.documentElement.requestFullscreen().catch(() => {
      vToast('无法进入全屏', 'info', '当前浏览器或环境不允许全屏显示。');
    });
  } else {
    vToast('当前浏览器不支持全屏', 'info');
  }
}

/* ------------------------------------------------------------------ */
/* Filmstrip                                                           */
/* ------------------------------------------------------------------ */

function renderFilmstrip() {
  const total = state.items.length;
  if (total <= 1) {
    els.filmstrip.hidden = true;
    els.filmTrack.innerHTML = '';
    return;
  }
  els.filmstrip.hidden = false;
  const start = Math.max(0, state.index - FILM_RADIUS);
  const end = Math.min(total, state.index + FILM_RADIUS + 1);
  const parts = [];
  for (let i = start; i < end; i += 1) {
    const img = state.items[i];
    const active = i === state.index;
    parts.push(`
      <button class="v-thumb${active ? ' active' : ''}" type="button" data-index="${i}" role="option" aria-selected="${active}" title="${escapeHtml(img.filename)}">
        <img src="${escapeHtml(img.urls.thumb)}" alt="" loading="lazy" decoding="async" draggable="false">
        ${img.has_ocr_text ? `<span class="v-thumb-ocr" title="已识别图内文字">${icon('scan-text')}</span>` : ''}
      </button>`);
  }
  els.filmTrack.innerHTML = parts.join('');
  const activeEl = els.filmTrack.querySelector('.v-thumb.active');
  if (activeEl) {
    requestAnimationFrame(() => {
      if (activeEl.isConnected) {
        activeEl.scrollIntoView({ behavior: state.booted ? 'smooth' : 'auto', inline: 'center', block: 'nearest' });
      }
    });
  }
}

/* ------------------------------------------------------------------ */
/* Detail loading (EXIF, OCR, tags)                                    */
/* ------------------------------------------------------------------ */

function clearOcrPoll() {
  if (state.ocrPollTimer) {
    clearTimeout(state.ocrPollTimer);
    state.ocrPollTimer = null;
  }
}

function scheduleOcrPoll() {
  clearOcrPoll();
  const d = state.detail;
  const item = currentItem();
  if (!d || !item || d.id !== item.id) return;
  if (d.ocr_status !== 'pending' && d.ocr_status !== 'processing') return;
  const targetId = item.id;
  state.ocrPollTimer = window.setTimeout(() => {
    state.ocrPollTimer = null;
    const cur = currentItem();
    const curDetail = state.detail;
    if (!cur || cur.id !== targetId || !curDetail || curDetail.id !== targetId) return;
    if (curDetail.ocr_status === 'pending' || curDetail.ocr_status === 'processing') {
      loadDetail(targetId, { silent: true });
    }
  }, 2400);
}

async function loadDetail(id, { silent = false } = {}) {
  const seq = ++state.detailSeq;
  try {
    const data = await api.image(id);
    if (seq !== state.detailSeq) return;
    const cur = currentItem();
    if (!cur || cur.id !== id) return;
    const detail = data.image;
    state.detail = detail;
    state.detailId = id;
    state.detailError = null;
    cur.tags = Array.isArray(detail.tags) ? detail.tags : [];
    cur.ocr_status = detail.ocr_status;
    cur.has_ocr_text = detail.ocr_status === 'done' && String(detail.ocr_text || '').trim().length > 0;
    if (cur.width !== detail.width || cur.height !== detail.height) {
      cur.width = detail.width;
      cur.height = detail.height;
    }
    renderPanel();
    scheduleOcrPoll();
  } catch (err) {
    if (seq !== state.detailSeq) return;
    const cur = currentItem();
    if (!cur || cur.id !== id) return;
    if (!silent) {
      state.detail = null;
      state.detailId = id;
      state.detailError = err?.message || '无法读取图片详情';
      renderPanel();
    }
  }
}

/* ------------------------------------------------------------------ */
/* Panel rendering                                                     */
/* ------------------------------------------------------------------ */

function updatePanelUi() {
  const open = state.panelOpen && Boolean(currentItem());
  els.ocrToggle.classList.toggle('active', open && state.panelTab === 'ocr');
  els.infoToggle.classList.toggle('active', open && state.panelTab === 'info');
  els.ocrToggle.setAttribute('aria-pressed', String(open && state.panelTab === 'ocr'));
  els.infoToggle.setAttribute('aria-pressed', String(open && state.panelTab === 'info'));
  for (const tab of els.panelTabs.querySelectorAll('[data-tab]')) {
    const active = tab.dataset.tab === state.panelTab;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
  }
  const showOcr = open && state.panelTab === 'ocr';
  const showInfo = open && state.panelTab === 'info';
  els.ocrSection.hidden = !showOcr;
  els.infoSection.hidden = !showInfo;
}

function openPanel(tab) {
  if (!currentItem()) return;
  state.panelOpen = true;
  if (tab) state.panelTab = tab;
  els.panel.hidden = false;
  updatePanelUi();
}

function closePanel() {
  state.panelOpen = false;
  els.panel.hidden = true;
  updatePanelUi();
}

function togglePanel(tab) {
  if (state.panelOpen && state.panelTab === tab) closePanel();
  else openPanel(tab);
}

function renderPanel() {
  renderOcrSection();
  renderInfoSection();
  renderQuickTags();
  updatePanelUi();
}

function detailLoadingHtml(text) {
  return `<div class="v-loading-block"><span class="v-spinner small"></span>${escapeHtml(text)}</div>`;
}

function detailErrorHtml() {
  return `
    <div class="v-ocr-empty error">
      ${icon('warning')}
      <strong>无法读取图片详情</strong>
      <span>${escapeHtml(state.detailError || '请稍后重试。')}</span>
      <button class="v-btn small" type="button" data-panel-action="reload-detail">${icon('refresh')}重试</button>
    </div>`;
}

function renderOcrSection() {
  const item = currentItem();
  if (!item) {
    els.ocrSection.innerHTML = '';
    return;
  }
  if (!state.detail || state.detailId !== item.id) {
    els.ocrSection.innerHTML = state.detailError && state.detailId === item.id
      ? detailErrorHtml()
      : detailLoadingHtml('正在读取文字识别结果…');
    return;
  }
  const d = state.detail;
  const status = d.ocr_status || 'pending';
  const parts = [];

  if (status === 'pending' || status === 'processing') {
    parts.push(`
      <div class="v-ocr-status pending">
        <span class="v-spinner small"></span>
        <span>${status === 'processing' ? '正在识别图片中的文字…' : '已排队，等待识别文字…'}</span>
        <span class="spacer"></span>
        <button class="v-btn small" type="button" data-ocr-action="reload">${icon('refresh')}刷新</button>
      </div>
      <div class="v-ocr-empty">
        ${icon('scan-text')}
        <strong>正在提取图中的中英文文字</strong>
        <span>识别在后台进行，完成后文字会自动出现在这里，并可用于图库顶部的搜索。通常只需要几秒钟。</span>
      </div>`);
  } else if (status === 'failed') {
    parts.push(`
      <div class="v-ocr-status failed">
        <span class="dot"></span>
        <span>文字识别失败</span>
        <span class="spacer"></span>
        <button class="v-btn small" type="button" data-ocr-action="reocr">${icon('refresh')}重新识别</button>
      </div>
      <div class="v-ocr-empty error">
        ${icon('warning')}
        <strong>这张图片识别失败了</strong>
        <span>${escapeHtml(d.ocr_error || '未知错误')}</span>
      </div>`);
  } else {
    const text = String(d.ocr_text || '').trim();
    if (text) {
      const charCount = text.replace(/\s+/g, '').length;
      parts.push(`
        <div class="v-ocr-status">
          <span class="dot"></span>
          <span>已识别约 ${charCount} 个字符</span>
          <span class="spacer"></span>
          <button class="v-btn small" type="button" data-ocr-action="copy">${icon('copy')}复制文字</button>
          <button class="v-btn small" type="button" data-ocr-action="reocr">${icon('refresh')}重新识别</button>
        </div>
        <div class="v-ocr-text" data-ocr-text>${escapeHtml(text)}</div>`);
    } else {
      parts.push(`
        <div class="v-ocr-status">
          <span class="dot"></span>
          <span>识别完成</span>
          <span class="spacer"></span>
          <button class="v-btn small" type="button" data-ocr-action="reocr">${icon('refresh')}重新识别</button>
        </div>
        <div class="v-ocr-empty">
          ${icon('scan-text')}
          <strong>未识别到文字</strong>
          <span>这张图片里没有检测到可识别的中英文文字。如果是文字较小的截图，可以尝试重新识别。</span>
        </div>`);
    }
  }

  const meta = [];
  if (d.ocr_at) meta.push(`识别时间 ${formatDateTimeShort(d.ocr_at)}`);
  meta.push('本地 OCR · 中文 + 英文');
  parts.push(`<div class="v-meta-line">${meta.map((x) => `<span>${escapeHtml(x)}</span>`).join('<span class="sep"></span>')}</div>`);
  parts.push(`<div class="v-note">${icon('info')}<span>识别出的文字会被用于图库顶部的搜索。如果文字有遗漏，可以点击「重新识别」再试一次。</span></div>`);

  els.ocrSection.innerHTML = parts.join('');
}

function exifItems(exif) {
  if (!exif) return [];
  const items = [];
  const camera = [exif.make, exif.model].filter(Boolean).join(' ').trim();
  if (camera) items.push({ label: '相机', value: camera, wide: true });
  if (exif.lens) items.push({ label: '镜头', value: exif.lens, wide: true });
  if (exif.focalLength != null || exif.focalLength35 != null) {
    let value = '';
    if (exif.focalLength != null) value = `${exif.focalLength} mm`;
    if (exif.focalLength35 != null) value += value ? `（等效 ${exif.focalLength35} mm）` : `等效 ${exif.focalLength35} mm`;
    items.push({ label: '焦距', value });
  }
  if (exif.fNumber != null) items.push({ label: '光圈', value: `f/${exif.fNumber}` });
  if (exif.exposureTime != null) items.push({ label: '快门', value: formatExposure(exif.exposureTime) || `${exif.exposureTime}s` });
  if (exif.iso != null) items.push({ label: '感光度', value: `ISO ${exif.iso}` });
  if (exif.software) items.push({ label: '处理软件', value: exif.software, wide: true });
  return items;
}

function renderInfoSection() {
  const item = currentItem();
  if (!item) {
    els.infoSection.innerHTML = '';
    return;
  }
  if (!state.detail || state.detailId !== item.id) {
    els.infoSection.innerHTML = state.detailError && state.detailId === item.id
      ? detailErrorHtml()
      : detailLoadingHtml('正在读取图片信息…');
    return;
  }
  const d = state.detail;
  const takenBadge = d.taken_source === 'exif'
    ? '<span class="v-badge">EXIF</span>'
    : '<span class="v-badge plain">文件时间</span>';
  const dims = d.width && d.height ? `${d.width} × ${d.height} 像素` : '未知';
  const folderPath = d.folder?.path || '—';
  const relDir = d.rel_dir ? `/${d.rel_dir}` : '根目录';

  const rows = `
    <div class="v-rows">
      <div class="v-row"><div class="v-row-label">尺寸</div><div class="v-row-value">${escapeHtml(dims)}</div></div>
      <div class="v-row"><div class="v-row-label">文件大小</div><div class="v-row-value">${escapeHtml(formatBytes(d.size))}</div></div>
      <div class="v-row"><div class="v-row-label">格式</div><div class="v-row-value">${escapeHtml(String(d.ext || '').toUpperCase() || '—')}</div></div>
      <div class="v-row"><div class="v-row-label">拍摄时间</div><div class="v-row-value">${escapeHtml(formatDateLong(d.taken_at))}${takenBadge}</div></div>
      <div class="v-row"><div class="v-row-label">所在文件夹</div><div class="v-row-value mono">${escapeHtml(folderPath)}</div></div>
      <div class="v-row"><div class="v-row-label">相对位置</div><div class="v-row-value mono">${escapeHtml(relDir)}</div></div>
      <div class="v-row"><div class="v-row-label">添加时间</div><div class="v-row-value">${escapeHtml(formatDateTimeShort(d.created_at))}</div></div>
      <div class="v-row"><div class="v-row-label">完整路径</div><div class="v-row-value mono">${escapeHtml(d.path || '—')}</div></div>
    </div>`;

  const exifList = exifItems(d.exif);
  const exifHtml = exifList.length
    ? `<div class="v-exif-grid">${exifList.map((it) => `
        <div class="v-exif-item${it.wide ? ' wide' : ''}">
          <div class="v-exif-label">${escapeHtml(it.label)}</div>
          <div class="v-exif-value">${escapeHtml(it.value)}</div>
        </div>`).join('')}</div>`
    : '<div class="v-tags-empty">这张图片没有可读取的 EXIF 拍摄参数，拍摄时间来自文件修改时间。</div>';

  const tags = Array.isArray(d.tags) ? d.tags : [];
  const tagsHtml = tags.length
    ? `<div class="v-tags">${tags.map((tag) => `
        <span class="v-tag" style="--tc:${escapeHtml(tag.color || TAG_COLORS[0])}">
          <span class="dot"></span>
          <span class="name">${escapeHtml(tag.name)}</span>
          <button class="v-tag-remove" type="button" data-tag-remove="${tag.id}" title="移除标签「${escapeHtml(tag.name)}」" aria-label="移除标签 ${escapeHtml(tag.name)}">${icon('x')}</button>
        </span>`).join('')}</div>`
    : '<div class="v-tags-empty">这张图片还没有标签。可以在下方添加已有标签，或新建一个标签。</div>';

  const tagIds = new Set(tags.map((tag) => tag.id));
  const available = state.allTags.filter((tag) => !tagIds.has(tag.id));
  const options = available.map((tag) => `<option value="${tag.id}">${escapeHtml(tag.name)}</option>`).join('');
  const addExistingHtml = available.length
    ? `<div class="v-tag-tool-label">${icon('tag')}添加已有标签</div>
       <div class="v-tag-tool-row">
         <select class="v-select" data-tag-select aria-label="选择要添加的标签">
           <option value="">选择已有标签…</option>${options}
         </select>
         <button class="v-btn small" type="button" data-tag-action="add">${icon('plus')}添加</button>
       </div>`
    : `<div class="v-tag-tool-label">${icon('tag')}${state.allTags.length ? '所有已有标签都已添加' : '还没有任何标签'}</div>`;

  els.infoSection.innerHTML = `
    <div class="v-filename">${escapeHtml(d.filename)}</div>
    <div class="v-card">${rows}</div>
    <div class="v-heading">拍摄参数</div>
    <div class="v-card">${exifHtml}</div>
    <div class="v-heading">标签</div>
    <div class="v-card">
      ${tagsHtml}
      <div class="v-tag-tools">
        ${addExistingHtml}
        <div class="v-tag-tool-label">${icon('sparkles')}新建标签并添加</div>
        <div class="v-tag-tool-row">
          <input class="v-input" type="text" data-new-tag-input maxlength="24" placeholder="输入新标签名称…" autocomplete="off" spellcheck="false" aria-label="新标签名称">
          <button class="v-btn small" type="button" data-tag-action="create">${icon('plus')}新建</button>
        </div>
      </div>
    </div>`;
}

/* ------------------------------------------------------------------ */
/* Quick tags (pinned footer of the inspector panel)                    */
/* ------------------------------------------------------------------ */

function clearQuickTagState() {
  state.quickCreating = false;
  state.quickDraft = '';
  state.quickSubmitting = false;
  state.quickBusy.clear();
}

function renderQuickTags() {
  if (!els.quickTags) return;
  const item = currentItem();
  if (!item) {
    els.quickTags.hidden = true;
    els.quickTags.innerHTML = '';
    return;
  }

  // Keep the caret while the list re-renders around an open create box (e.g. a chip toggled meanwhile).
  const active = document.activeElement;
  const hadInputFocus = active instanceof HTMLInputElement
    && active.matches('[data-quick-tag-input]')
    && els.quickTags.contains(active);
  const selStart = hadInputFocus ? active.selectionStart : null;
  const selEnd = hadInputFocus ? active.selectionEnd : null;
  const prevList = els.quickTags.querySelector('.v-quick-list');
  const prevListScroll = prevList ? prevList.scrollTop : 0;

  const tags = Array.isArray(state.allTags) ? state.allTags : [];
  const applied = new Set((item.tags || []).map((tag) => tag.id));
  let appliedCount = 0;
  for (const tag of tags) {
    if (applied.has(tag.id)) appliedCount += 1;
  }

  const chips = tags.map((tag) => {
    const on = applied.has(tag.id);
    const busy = state.quickBusy.has(tag.id);
    const label = `${on ? '移除' : '添加'}标签「${tag.name}」`;
    return `<button class="v-qtag${on ? ' on' : ''}${busy ? ' busy' : ''}" type="button" data-quick-tag="${tag.id}" aria-pressed="${on}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}"${busy ? ' disabled' : ''} style="--tc:${escapeHtml(tag.color || TAG_COLORS[0])}"><span class="dot"></span><span class="name">${escapeHtml(tag.name)}</span>${icon(on ? 'check' : 'plus')}</button>`;
  }).join('');

  const listHtml = tags.length
    ? `<div class="v-quick-list" role="group" aria-label="全部标签，点击即可添加或移除">${chips}</div>`
    : `<div class="v-quick-empty">${icon('tag-plus')}<span>还没有标签，点击「新建」创建并立即添加到这张照片。</span></div>`;

  const busyCreate = state.quickSubmitting;
  const createRow = state.quickCreating
    ? `<div class="v-quick-create">
        <input class="v-input" type="text" data-quick-tag-input maxlength="24" placeholder="输入标签名称，回车添加…" value="${escapeHtml(state.quickDraft)}" autocomplete="off" spellcheck="false" aria-label="新标签名称"${busyCreate ? ' disabled' : ''}>
        <button class="v-btn small primary" type="button" data-quick-action="create"${busyCreate ? ' disabled' : ''}>${busyCreate ? '<span class="v-spinner small"></span>添加中' : `${icon('plus')}添加`}</button>
      </div>`
    : '';

  els.quickTags.hidden = false;
  els.quickTags.innerHTML = `
    <div class="v-quick-head">
      <div class="v-quick-title">
        ${icon('tag')}
        <span>快速标签</span>
        ${tags.length ? `<span class="v-quick-count" title="已添加 ${appliedCount} 个，共 ${tags.length} 个标签">已加 ${appliedCount}/${tags.length}</span>` : ''}
      </div>
      <button class="v-quick-new${state.quickCreating ? ' active' : ''}" type="button" data-quick-action="toggle-create" aria-expanded="${state.quickCreating}" title="${state.quickCreating ? '收起新建标签' : '新建标签并立即添加'}"${busyCreate ? ' disabled' : ''}>${icon('plus')}<span>新建</span></button>
    </div>
    ${createRow}
    ${listHtml}`;

  // Re-rendering replaces the chips; keep the list where the user had scrolled it.
  const nextList = els.quickTags.querySelector('.v-quick-list');
  if (nextList && prevListScroll > 0) nextList.scrollTop = prevListScroll;

  if (hadInputFocus && state.quickCreating) {
    const input = els.quickTags.querySelector('[data-quick-tag-input]');
    if (input) {
      input.focus({ preventScroll: true });
      if (selStart != null && selEnd != null) {
        try {
          input.setSelectionRange(selStart, selEnd);
        } catch {
          /* ignore */
        }
      }
    }
  }
}

function toggleQuickCreate() {
  if (!currentItem() || state.quickSubmitting) return;
  state.quickCreating = !state.quickCreating;
  if (!state.quickCreating) state.quickDraft = '';
  renderQuickTags();
  if (state.quickCreating) els.quickTags.querySelector('[data-quick-tag-input]')?.focus();
}

function cancelQuickCreate() {
  state.quickCreating = false;
  state.quickDraft = '';
  renderQuickTags();
  els.quickTags.querySelector('[data-quick-action="toggle-create"]')?.focus();
}

function toggleQuickTag(tagId) {
  const item = currentItem();
  const tag = state.allTags.find((t) => t.id === tagId);
  if (!item || !tag || state.quickBusy.has(tagId)) return;
  const attached = (item.tags || []).some((t) => t.id === tagId);
  if (attached) {
    mutateImageTags({ removeTagIds: [tagId] }, `已移除标签「${tag.name}」`, { busyTagId: tagId });
  } else {
    mutateImageTags({ addTagIds: [tagId] }, `已添加标签「${tag.name}」`, { busyTagId: tagId });
  }
}

async function submitQuickTag() {
  if (state.quickSubmitting) return;
  const item = currentItem();
  if (!item) return;
  const targetId = item.id;
  const input = els.quickTags.querySelector('[data-quick-tag-input]');
  const name = (input ? input.value : state.quickDraft).replace(/\s+/g, ' ').trim();
  if (!name) {
    vToast('请输入标签名称', 'info');
    input?.focus();
    return;
  }
  if (name.length > 24) {
    vToast('标签名称不能超过 24 个字', 'error');
    input?.focus();
    return;
  }
  state.quickDraft = name;

  const existing = state.allTags.find((tag) => tag.name.toLowerCase() === name.toLowerCase());
  if (existing) {
    const attached = (item.tags || []).some((tag) => tag.id === existing.id);
    if (attached) {
      vToast('已存在同名标签', 'info', `标签「${existing.name}」已经在这张图片上了。`);
      input?.focus();
      input?.select();
      return;
    }
    // Typing the name of an existing tag attaches it right away — no duplicate is created.
    const ok = await mutateImageTags({ addTagIds: [existing.id] }, `已添加标签「${existing.name}」`, { busyTagId: existing.id });
    if (ok && currentItem()?.id === targetId) {
      state.quickCreating = false;
      state.quickDraft = '';
      renderQuickTags();
    }
    return;
  }

  state.quickSubmitting = true;
  renderQuickTags();
  const color = TAG_COLORS[state.allTags.length % TAG_COLORS.length];
  const ok = await mutateImageTags({ newTagName: name, newTagColor: color }, `已新建并添加标签「${name}」`);
  // Navigating away resets the quick-tag state already; don't touch the new photo's composer.
  if (currentItem()?.id !== targetId) return;
  state.quickSubmitting = false;
  if (ok) {
    state.quickCreating = false;
    state.quickDraft = '';
  }
  renderQuickTags();
  if (!ok) {
    // Keep the draft in place for a quick retry.
    const again = els.quickTags.querySelector('[data-quick-tag-input]');
    if (again) {
      again.focus();
      try {
        again.setSelectionRange(again.value.length, again.value.length);
      } catch {
        /* ignore */
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* OCR / tag actions                                                   */
/* ------------------------------------------------------------------ */

async function copyTextToClipboard(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* fall through to legacy path */
    }
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.left = '-9999px';
  ta.style.top = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

async function copyOcrText() {
  const text = String(state.detail?.ocr_text || '').trim();
  if (!text) {
    vToast('没有可复制的文字', 'info');
    return;
  }
  const ok = await copyTextToClipboard(text);
  if (ok) vToast('已复制识别文字', 'success', `共 ${text.replace(/\s+/g, '').length} 个字符`);
  else vToast('复制失败', 'error', '请手动选中文字后复制。');
}

async function reocrCurrent() {
  const item = currentItem();
  if (!item) return;
  try {
    await api.reocr(item.id);
    item.ocr_status = 'pending';
    item.has_ocr_text = false;
    if (state.detail && state.detailId === item.id) {
      state.detail.ocr_status = 'pending';
      state.detail.ocr_text = '';
      state.detail.ocr_error = null;
      state.detail.ocr_at = null;
    }
    renderPanel();
    renderFilmstrip();
    scheduleOcrPoll();
    vToast('已重新加入识别队列', 'info', '识别完成后会自动更新这里的文字。');
  } catch (err) {
    vToast('重新识别失败', 'error', err?.message || '请稍后重试。');
  }
}

async function mutateImageTags(payload, successMessage, opts = {}) {
  const item = currentItem();
  if (!item) return false;
  const targetId = item.id;
  const busyTag = opts.busyTagId != null ? Number(opts.busyTagId) : null;
  if (busyTag && state.quickBusy.has(busyTag)) return false;
  if (busyTag) {
    state.quickBusy.add(busyTag);
    renderQuickTags();
  }
  try {
    const res = await api.imageTags(targetId, payload);
    const cur = currentItem();
    // Only touch the UI when the request finished before the user navigated to another photo.
    if (cur && cur.id === targetId) {
      const updatedTags = Array.isArray(res.tags) ? res.tags : [];
      cur.tags = updatedTags;
      if (state.detail && state.detail.id === targetId) state.detail.tags = updatedTags;
      try {
        const tagsRes = await api.tags();
        state.allTags = Array.isArray(tagsRes.tags) ? tagsRes.tags : state.allTags;
      } catch {
        /* keep previous tag list */
      }
      if (currentItem()?.id === targetId) {
        renderInfoSection();
        renderQuickTags();
      }
    }
    vToast(successMessage, 'success');
    return true;
  } catch (err) {
    vToast('更新标签失败', 'error', err?.message || '请稍后重试。');
    return false;
  } finally {
    if (currentItem()?.id === targetId) {
      if (busyTag) state.quickBusy.delete(busyTag);
      renderQuickTags();
    }
  }
}

function addExistingTag() {
  const select = els.infoSection.querySelector('[data-tag-select]');
  if (!select) return;
  const value = Number(select.value);
  if (!value) {
    vToast('请先选择一个标签', 'info');
    select.focus();
    return;
  }
  mutateImageTags({ addTagIds: [value] }, '已添加标签');
}

function createAndAddTag() {
  const input = els.infoSection.querySelector('[data-new-tag-input]');
  if (!input) return;
  const name = input.value.replace(/\s+/g, ' ').trim();
  if (!name) {
    vToast('请输入新标签名称', 'info');
    input.focus();
    return;
  }
  if (name.length > 24) {
    vToast('标签名称不能超过 24 个字', 'error');
    input.focus();
    return;
  }
  const existing = state.allTags.find((tag) => tag.name.toLowerCase() === name.toLowerCase());
  if (existing) {
    const attached = (currentItem()?.tags || []).some((tag) => tag.id === existing.id);
    vToast('已存在同名标签', 'info', attached ? `标签「${existing.name}」已经在这张图片上了。` : `标签「${existing.name}」已存在，请从上方「添加已有标签」中选择。`);
    input.focus();
    input.select();
    return;
  }
  const color = TAG_COLORS[state.allTags.length % TAG_COLORS.length];
  mutateImageTags({ newTagName: name, newTagColor: color }, `已新建并添加标签「${name}」`);
}

/* ------------------------------------------------------------------ */
/* SSE (live OCR updates)                                              */
/* ------------------------------------------------------------------ */

function connectEvents() {
  if (!('EventSource' in window)) return;
  const source = new EventSource('/api/events');
  source.onmessage = (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'image-ocr') {
      const id = Number(msg.id);
      const item = state.items.find((it) => it.id === id);
      if (item) {
        item.ocr_status = msg.ocr_status;
        item.has_ocr_text = Boolean(msg.has_text);
        if (id === currentItem()?.id) {
          renderFilmstrip();
          loadDetail(id, { silent: true });
        }
      }
    }
  };
}

/* ------------------------------------------------------------------ */
/* Event wiring                                                        */
/* ------------------------------------------------------------------ */

function bindUi() {
  els.back.addEventListener('click', goBack);
  els.ocrToggle.addEventListener('click', () => togglePanel('ocr'));
  els.infoToggle.addEventListener('click', () => togglePanel('info'));
  els.panelClose.addEventListener('click', closePanel);

  els.panelTabs.addEventListener('click', (event) => {
    const tab = event.target.closest('[data-tab]');
    if (!tab) return;
    const name = tab.dataset.tab;
    if (name !== 'ocr' && name !== 'info') return;
    state.panelTab = name;
    updatePanelUi();
  });

  els.prev.addEventListener('click', () => goRelative(-1));
  els.next.addEventListener('click', () => goRelative(1));

  els.filmTrack.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-index]');
    if (!btn) return;
    const index = Number(btn.dataset.index);
    if (Number.isInteger(index)) activateIndex(index);
  });
  els.filmTrack.addEventListener('error', (event) => {
    const img = event.target;
    if (img instanceof HTMLImageElement) img.style.visibility = 'hidden';
  }, true);

  els.toolbar.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    if (act === 'zoom-in') zoomStep(1);
    else if (act === 'zoom-out') zoomStep(-1);
    else if (act === 'fit' || act === 'zoom-fit') fitToView();
    else if (act === 'actual') actualSize();
    else if (act === 'rotate-left') rotate(-90);
    else if (act === 'rotate-right') rotate(90);
    else if (act === 'fullscreen') toggleFullscreen();
  });

  els.errorActions.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    if (action === 'retry') boot();
    else if (action === 'retry-image') {
      const item = currentItem();
      if (item) preloadNeighbors();
      loadCurrentImage();
    } else if (action === 'back') goBack();
  });

  els.ocrSection.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-ocr-action], [data-panel-action]');
    if (!btn) return;
    if (btn.dataset.panelAction === 'reload-detail') {
      const item = currentItem();
      if (item) {
        state.detailError = null;
        renderPanel();
        loadDetail(item.id);
      }
      return;
    }
    const action = btn.dataset.ocrAction;
    if (action === 'copy') copyOcrText();
    else if (action === 'reocr') reocrCurrent();
    else if (action === 'reload') {
      const item = currentItem();
      if (item) loadDetail(item.id, { silent: true });
    }
  });

  els.infoSection.addEventListener('click', (event) => {
    const reload = event.target.closest('[data-panel-action="reload-detail"]');
    if (reload) {
      const item = currentItem();
      if (item) {
        state.detailError = null;
        renderPanel();
        loadDetail(item.id);
      }
      return;
    }
    const removeBtn = event.target.closest('[data-tag-remove]');
    if (removeBtn) {
      const tagId = Number(removeBtn.dataset.tagRemove);
      if (tagId) mutateImageTags({ removeTagIds: [tagId] }, '已移除标签');
      return;
    }
    const actionBtn = event.target.closest('[data-tag-action]');
    if (!actionBtn) return;
    const action = actionBtn.dataset.tagAction;
    if (action === 'add') addExistingTag();
    else if (action === 'create') createAndAddTag();
  });
  els.infoSection.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement && event.target.matches('[data-new-tag-input]')) {
      event.preventDefault();
      createAndAddTag();
    }
  });

  els.quickTags.addEventListener('click', (event) => {
    const tagBtn = event.target.closest('[data-quick-tag]');
    if (tagBtn) {
      toggleQuickTag(Number(tagBtn.dataset.quickTag));
      return;
    }
    const actionBtn = event.target.closest('[data-quick-action]');
    if (!actionBtn) return;
    const action = actionBtn.dataset.quickAction;
    if (action === 'toggle-create') toggleQuickCreate();
    else if (action === 'create') submitQuickTag();
  });
  els.quickTags.addEventListener('input', (event) => {
    if (event.target instanceof HTMLInputElement && event.target.matches('[data-quick-tag-input]')) {
      state.quickDraft = event.target.value;
    }
  });
  els.quickTags.addEventListener('keydown', (event) => {
    if (!(event.target instanceof HTMLInputElement) || !event.target.matches('[data-quick-tag-input]')) return;
    if (event.key === 'Enter') {
      if (event.isComposing || event.keyCode === 229) return; // IME candidate confirmation
      event.preventDefault();
      submitQuickTag();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (!state.quickSubmitting) cancelQuickCreate();
    }
  });

  // Zoom with wheel around cursor
  els.viewport.addEventListener('wheel', (event) => {
    if (!state.imageReady) return;
    if (event.target.closest('.v-toolbar')) return;
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? 320 : 1;
    const factor = Math.exp(-event.deltaY * unit * 0.0016);
    zoomAt(state.transform.zoom * factor, event.clientX, event.clientY);
  }, { passive: false });

  // Double-click: toggle fit / 100%
  els.viewport.addEventListener('dblclick', (event) => {
    if (!state.imageReady) return;
    if (event.target.closest('.v-toolbar, .v-nav, .v-state')) return;
    const t = state.transform;
    if (t.zoom > 1.02) {
      fitToView();
    } else {
      const target = clamp(Math.max(2, 1 / t.fitRatio), 1.05, MAX_ZOOM);
      zoomAt(target, event.clientX, event.clientY);
    }
  });

  // Drag pan (only when zoomed in)
  els.viewport.addEventListener('pointerdown', (event) => {
    if (!state.imageReady || event.button !== 0) return;
    if (event.target.closest('.v-toolbar, .v-nav, .v-state')) return;
    if (state.transform.zoom <= 1.001) return;
    event.preventDefault();
    state.dragging = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      tx: state.transform.tx,
      ty: state.transform.ty,
    };
    try {
      els.viewport.setPointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
    els.viewport.classList.remove('animate');
    els.viewport.classList.add('dragging', 'grabbing');
    markTouched();
  });
  els.viewport.addEventListener('pointermove', (event) => {
    const drag = state.dragging;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const t = state.transform;
    t.tx = drag.tx + (event.clientX - drag.startX);
    t.ty = drag.ty + (event.clientY - drag.startY);
    clampPan();
    applyTransform(false);
  });
  const endDrag = (event) => {
    const drag = state.dragging;
    if (!drag || (event && drag.pointerId !== event.pointerId)) return;
    state.dragging = null;
    els.viewport.classList.remove('dragging', 'grabbing');
    try {
      if (event && els.viewport.hasPointerCapture(event.pointerId)) {
        els.viewport.releasePointerCapture(event.pointerId);
      }
    } catch {
      /* ignore */
    }
    updateViewportClasses();
  };
  els.viewport.addEventListener('pointerup', endDrag);
  els.viewport.addEventListener('pointercancel', endDrag);
  els.viewport.addEventListener('lostpointercapture', endDrag);

  // Image element mousedown shouldn't start native image drag
  els.image.addEventListener('dragstart', (event) => event.preventDefault());

  // Fullscreen changes
  document.addEventListener('fullscreenchange', () => {
    const active = Boolean(document.fullscreenElement);
    els.fullscreen.classList.toggle('active', active);
    els.fullscreen.title = active ? '退出全屏 (F)' : '全屏 (F)';
    requestAnimationFrame(() => {
      if (state.imageReady) computeFit(false);
    });
  });

  // Resize: keep fit & pan valid
  if ('ResizeObserver' in window) {
    const ro = new ResizeObserver(() => {
      if (!state.imageReady) return;
      computeFit(false);
    });
    ro.observe(els.viewport);
  } else {
    window.addEventListener('resize', () => {
      if (state.imageReady) computeFit(false);
    });
  }

  // Keyboard shortcuts
  document.addEventListener('keydown', (event) => {
    const target = event.target;
    const typing = target instanceof HTMLElement
      && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
    if (typing) {
      if (event.key === 'Escape') target.blur();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    switch (event.key) {
      case 'ArrowLeft': event.preventDefault(); goRelative(-1); break;
      case 'ArrowRight': event.preventDefault(); goRelative(1); break;
      case 'Home': event.preventDefault(); activateIndex(0); break;
      case 'End': event.preventDefault(); activateIndex(state.items.length - 1); break;
      case '+':
      case '=': event.preventDefault(); zoomStep(1); break;
      case '-':
      case '_': event.preventDefault(); zoomStep(-1); break;
      case '0': event.preventDefault(); fitToView(); break;
      case '1': event.preventDefault(); actualSize(); break;
      case 'r': event.preventDefault(); rotate(90); break;
      case 'R': event.preventDefault(); rotate(-90); break;
      case 't':
      case 'T': event.preventDefault(); togglePanel('ocr'); break;
      case 'i':
      case 'I': event.preventDefault(); togglePanel('info'); break;
      case 'f':
      case 'F': event.preventDefault(); toggleFullscreen(); break;
      case 'Escape':
        event.preventDefault();
        if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
        else goBack();
        break;
      default: break;
    }
  });
}

/* ------------------------------------------------------------------ */
/* Start                                                               */
/* ------------------------------------------------------------------ */

parseContext();
bindUi();
updatePanelUi();
connectEvents();
boot();
