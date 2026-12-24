import { api } from './api.js';
import { icon, escapeHtml, showToast, debounce, isMacPlatform, TAG_COLORS } from './ui.js';
import {
  welcomeHtml,
  loadingHtml,
  emptyHtml,
  folderTreeHtml,
  sidebarTagsHtml,
  breadcrumbHtml,
  viewMeta,
  filterBarHtml,
  cardMetaHtml,
  galleryHtml,
  timelineHtml,
} from './templates.js';
import {
  confirmDialog,
  newTagDialog,
  tagModal,
  folderDialog,
} from './modals.js';

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch((err) => {
    console.warn('[photoflow] service worker registration failed:', err);
  });
}

const $ = (id) => document.getElementById(id);

const els = {
  sidebar: $('sidebar'),
  sidebarToggle: $('sidebarToggle'),
  sidebarScrim: $('sidebarScrim'),
  searchForm: $('searchForm'),
  searchBox: $('searchForm')?.closest('.search-box') || $('searchForm'),
  searchInput: $('searchInput'),
  searchClear: $('searchClear'),
  searchKbd: $('searchKbd'),
  ocrPill: $('ocrPill'),
  ocrIcon: $('ocrIcon'),
  ocrLabel: $('ocrLabel'),
  ocrProgressBar: $('ocrProgressBar'),
  topProgress: $('topProgress'),
  topProgressBar: $('topProgressBar'),
  refreshBtn: $('refreshBtn'),
  addFolderBtn: $('addFolderBtn'),
  sideAddFolder: $('sideAddFolder'),
  sideAddTag: $('sideAddTag'),
  libraryCount: $('libraryCount'),
  navAll: $('navAll'),
  navAllCount: $('navAllCount'),
  navHidden: $('navHidden'),
  navHiddenCount: $('navHiddenCount'),
  folderTree: $('folderTree'),
  tagList: $('tagList'),
  footerDot: $('footerDot'),
  footerStatusText: $('footerStatusText'),
  breadcrumb: $('breadcrumb'),
  viewTitle: $('viewTitle'),
  viewSubtitle: $('viewSubtitle'),
  sortSelect: $('sortSelect'),
  selectAllBtn: $('selectAllBtn'),
  selectAllLabel: $('selectAllLabel'),
  filterBar: $('filterBar'),
  gallery: $('gallery'),
  emptyState: $('emptyState'),
  timelineList: $('timelineList'),
  selectionBar: $('selectionBar'),
  selCount: $('selCount'),
  selHideLabel: $('selHideLabel'),
  selHideIcon: $('selHideIcon'),
  cardTagPopover: $('cardTagPopover'),
  modalRoot: $('modalRoot'),
  toastRoot: $('toastRoot'),
};

const SORTS = new Set(['newest', 'oldest', 'name', 'name_desc', 'added']);

const state = {
  folders: [],
  tags: [],
  untaggedCount: 0,
  stats: null,
  ocr: null,
  images: [],
  total: 0,
  timeline: [],
  tokens: [],
  filter: { folderId: null, dir: '', tagId: null, untagged: false, hidden: false, q: '', sort: 'newest' },
  selected: new Set(),
  lastSelectedIndex: -1,
  scanning: new Map(),
  collapsed: new Set(),
  activeMonth: null,
  loading: false,
  loaded: false,
  rescanning: false,
  hiding: false,
  scrollSpyLockUntil: 0,
};

let imagesController = null;
let imagesSeq = 0;
let lastOcrActive = false;
let ocrBatchAnnounced = false;
let searchRefreshTimer = null;
let searchRefreshAt = 0;
let scrollRaf = 0;

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

function normalizeDir(dir) {
  return String(dir ?? '')
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\/{2,}/g, '/');
}

function currentFolder() {
  return state.folders.find((f) => f.id === state.filter.folderId) || null;
}

function currentTag() {
  return state.tags.find((t) => t.id === state.filter.tagId) || null;
}

function hasScopeFilter() {
  return state.filter.folderId != null || state.filter.tagId != null || state.filter.untagged || state.filter.hidden;
}

function getLastDest() {
  try {
    return localStorage.getItem('pf:lastDest') || '';
  } catch {
    return '';
  }
}

function setLastDest(value) {
  try {
    localStorage.setItem('pf:lastDest', value);
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ */
/* URL state                                                           */
/* ------------------------------------------------------------------ */

function parseUrlIntoState() {
  const params = new URLSearchParams(window.location.search);
  const filter = state.filter;
  const rawFolder = Number(params.get('folder'));
  filter.folderId = Number.isInteger(rawFolder) && rawFolder > 0 ? rawFolder : null;
  filter.dir = filter.folderId ? normalizeDir(params.get('dir') || '') : '';

  const rawTag = params.get('tag');
  if (rawTag === 'untagged') {
    filter.untagged = true;
    filter.tagId = null;
  } else {
    const tagId = Number(rawTag);
    filter.tagId = Number.isInteger(tagId) && tagId > 0 ? tagId : null;
    filter.untagged = false;
  }
  filter.hidden = params.get('hidden') === '1';
  if (filter.hidden) {
    filter.folderId = null;
    filter.dir = '';
    filter.tagId = null;
    filter.untagged = false;
  } else if (filter.tagId != null || filter.untagged) {
    filter.folderId = null;
    filter.dir = '';
  }

  filter.q = String(params.get('q') || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const sort = params.get('sort');
  filter.sort = SORTS.has(sort) ? sort : 'newest';
}

function syncUrl() {
  const f = state.filter;
  const params = new URLSearchParams();
  if (f.hidden) {
    params.set('hidden', '1');
  } else {
    if (f.folderId != null) {
      params.set('folder', String(f.folderId));
      if (f.dir) params.set('dir', f.dir);
    }
    if (f.untagged) params.set('tag', 'untagged');
    else if (f.tagId != null) params.set('tag', String(f.tagId));
  }
  if (f.q) params.set('q', f.q);
  if (f.sort && f.sort !== 'newest') params.set('sort', f.sort);
  const qs = params.toString();
  const next = qs ? `/?${qs}` : '/';
  try {
    window.history.replaceState(null, '', next);
  } catch {
    /* ignore */
  }
}

function apiParams() {
  const f = state.filter;
  const params = { sort: f.sort };
  if (f.hidden) {
    params.hidden = 1;
  } else {
    if (f.folderId != null) {
      params.folder_id = f.folderId;
      if (f.dir) params.dir = f.dir;
    }
    if (f.untagged) params.tag_id = 'untagged';
    else if (f.tagId != null) params.tag_id = f.tagId;
  }
  if (f.q) params.q = f.q;
  return params;
}

function viewerContext() {
  const f = state.filter;
  const ctx = {};
  if (f.hidden) {
    ctx.hidden = 1;
  } else {
    if (f.folderId != null) {
      ctx.folder_id = f.folderId;
      if (f.dir) ctx.dir = f.dir;
    }
    if (f.untagged) ctx.tag_id = 'untagged';
    else if (f.tagId != null) ctx.tag_id = f.tagId;
  }
  if (f.q) ctx.q = f.q;
  if (f.sort) ctx.sort = f.sort;
  return ctx;
}

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

function renderSidebar() {
  const f = state.filter;
  const allCount = state.stats
    ? state.stats.totalImages
    : state.folders.reduce((sum, folder) => sum + (folder.count || 0), 0);
  const hiddenCount = state.stats && Number.isFinite(state.stats.hiddenImages)
    ? state.stats.hiddenImages
    : 0;

  els.libraryCount.textContent = state.folders.length ? `${state.folders.length} 个文件夹` : '';
  els.navAllCount.textContent = String(allCount ?? 0);
  els.navAll.classList.toggle('active', !hasScopeFilter());
  els.navHiddenCount.textContent = String(hiddenCount);
  els.navHidden.classList.toggle('active', Boolean(f.hidden));
  els.folderTree.innerHTML = folderTreeHtml(state.folders, f, state.scanning, state.collapsed);
  els.tagList.innerHTML = sidebarTagsHtml(state.tags, state.untaggedCount, f);
}

function syncHideActionUi() {
  const hiddenView = Boolean(state.filter.hidden);
  if (els.selHideLabel) els.selHideLabel.textContent = hiddenView ? '取消隐藏' : '隐藏';
  const use = els.selHideIcon?.querySelector('use');
  if (use) use.setAttribute('href', `/assets/icons.svg#${hiddenView ? 'i-eye' : 'i-eye-off'}`);
  const btn = els.selectionBar?.querySelector('[data-batch="hide"]');
  if (btn) {
    btn.disabled = Boolean(state.hiding);
    const label = hiddenView ? '取消隐藏所选图片' : '隐藏所选图片';
    btn.title = label;
    btn.setAttribute('aria-label', label);
  }
}

function renderHeader() {
  const f = state.filter;
  const folder = currentFolder();
  const tag = currentTag();
  els.breadcrumb.innerHTML = breadcrumbHtml(f, folder, tag);
  const meta = viewMeta({
    filter: f,
    folder,
    tag,
    loaded: state.loaded,
    loading: state.loading,
    total: state.total,
    ocr: state.ocr,
  });
  els.viewTitle.textContent = meta.title;
  els.viewSubtitle.textContent = meta.subtitle;
  if (els.sortSelect.value !== f.sort) els.sortSelect.value = f.sort;
  syncHideActionUi();

  const allSelected = state.images.length > 0 && state.selected.size === state.images.length;
  els.selectAllLabel.textContent = allSelected ? '取消全选' : '全选';
  els.selectAllBtn.disabled = state.images.length === 0;
  els.selectAllBtn.title = allSelected ? '取消选择当前列表中的全部图片' : '选择当前列表中的全部图片';
}

function renderFilterBar() {
  const html = filterBarHtml({
    filter: state.filter,
    folder: currentFolder(),
    tag: currentTag(),
    total: state.total,
    loaded: state.loaded,
    ocr: state.ocr,
  });
  els.filterBar.hidden = !html;
  els.filterBar.innerHTML = html;
}

function showMediaError(img) {
  const media = img.closest('.card-media');
  if (!media || media.classList.contains('error')) return;
  media.classList.remove('loaded');
  media.classList.add('error');
  img.remove();
  if (!media.querySelector('.media-error')) {
    media.insertAdjacentHTML('afterbegin', `<div class="media-error">${icon('image')}<span>无法预览</span></div>`);
  }
}

function markLoadedMedia() {
  for (const img of els.gallery.querySelectorAll('.card-media img')) {
    if (!img.complete) continue;
    if (img.naturalWidth > 0) {
      img.closest('.card-media')?.classList.add('loaded');
    } else {
      showMediaError(img);
    }
  }
}

function renderGallery() {
  els.gallery.classList.toggle('is-loading', Boolean(state.loading));
  const activeEl = document.activeElement;
  const focusedTagId = activeEl instanceof HTMLElement
    && activeEl.matches('[data-card-tag]')
    && els.gallery.contains(activeEl)
    ? activeEl.dataset.cardTag
    : null;
  if (!state.images.length) {
    els.gallery.innerHTML = '';
    els.gallery.hidden = true;
    renderEmptyState();
    syncCardTagAfterRender();
    return;
  }
  els.gallery.hidden = false;
  els.emptyState.hidden = true;
  els.emptyState.innerHTML = '';
  els.gallery.innerHTML = galleryHtml(state.images, {
    selected: state.selected,
    tokens: state.tokens,
    viewerContext: viewerContext(),
  });
  markLoadedMedia();
  syncCardTagAfterRender();
  if (focusedTagId != null) {
    els.gallery.querySelector(`[data-card-tag="${CSS.escape(focusedTagId)}"]`)?.focus({ preventScroll: true });
  }
}

function renderEmptyState() {
  if (state.images.length > 0) {
    els.emptyState.hidden = true;
    els.emptyState.innerHTML = '';
    return;
  }
  const f = state.filter;
  const folder = currentFolder();
  const tag = currentTag();
  let html;

  if (!state.folders.length) {
    html = welcomeHtml();
  } else if (!state.loaded) {
    html = loadingHtml();
  } else if (f.q) {
    const ocrRemaining = state.ocr ? (state.ocr.pending || 0) + (state.ocr.processing || 0) : 0;
    let message = `没有图片的文字、文件名或标签同时包含「${escapeHtml(f.q)}」。`;
    if (f.hidden) message += '当前只在「已隐藏」的图片中搜索，可以返回全部图片后再试。';
    else if (f.folderId != null && folder) message += `当前只在文件夹「${escapeHtml(folder.name)}」中搜索，可以清除文件夹筛选后再试。`;
    if (ocrRemaining > 0) message += '后台仍在识别剩余图片中的文字，识别完成后结果会自动更新。';
    html = emptyHtml({
      iconName: 'search',
      title: '没有找到匹配的图片',
      message,
      actions: [
        { action: 'clear-search', label: '清除搜索', icon: 'x', primary: true },
        { action: 'clear-filters', label: '清除全部筛选', icon: 'refresh' },
      ],
    });
  } else if (f.hidden) {
    html = emptyHtml({
      iconName: 'eye-off',
      title: '没有隐藏的图片',
      message: '在「全部图片」中选中照片后点击下方工具栏的「隐藏」，照片会从图库主列表收起并显示在这里，原始文件不会被改动。',
      actions: [{ action: 'clear-filters', label: '查看全部图片', icon: 'image', primary: true }],
    });
  } else if (f.untagged) {
    html = emptyHtml({
      iconName: 'tag',
      title: '所有图片都已标记',
      message: '图库中的每张图片都至少有一个标签。可以清除筛选查看全部图片。',
      actions: [{ action: 'clear-filters', label: '清除筛选', icon: 'x', primary: true }],
    });
  } else if (f.tagId != null && tag) {
    html = emptyHtml({
      iconName: 'tag',
      title: `标签「${tag.name}」下还没有图片`,
      message: '勾选图片后点击下方工具栏的「标签」，即可批量添加这个标签。',
      actions: [{ action: 'clear-filters', label: '查看全部图片', icon: 'refresh', primary: true }],
    });
  } else if (f.folderId != null && folder && f.dir) {
    html = emptyHtml({
      iconName: 'folder',
      title: '这个子文件夹里没有图片',
      message: `子文件夹「${escapeHtml(f.dir)}」下没有索引到图片，可以返回文件夹根目录查看。`,
      actions: [
        { action: 'folder-root', label: '返回文件夹根目录', icon: 'arrow-up', primary: true },
        { action: 'rescan', label: '重新扫描', icon: 'refresh' },
      ],
    });
  } else if (f.folderId != null && folder) {
    if (state.scanning.has(folder.id)) {
      html = emptyHtml({
        iconName: 'folder',
        title: `正在扫描「${folder.name}」…`,
        message: 'Photo Flow 正在读取图片、提取拍摄时间并生成缩略图，图片会陆续出现在这里。',
        actions: [],
      });
    } else {
      html = emptyHtml({
        iconName: 'folder',
        title: `「${folder.name}」里还没有图片`,
        message: '该文件夹中没有发现支持的图片格式（JPG、PNG、WebP、GIF、BMP、HEIC、TIFF 等），或文件暂时无法读取。可以尝试重新扫描。',
        actions: [
          { action: 'rescan', label: '重新扫描', icon: 'refresh', primary: true },
          { action: 'add', label: '添加其他文件夹', icon: 'folder-plus' },
        ],
      });
    }
  } else if (state.scanning.size > 0) {
    html = emptyHtml({
      iconName: 'folder',
      title: '正在扫描文件夹…',
      message: '正在读取图片并建立索引，稍后图片会自动显示在这里。',
      actions: [],
    });
  } else {
    html = emptyHtml({
      iconName: 'image',
      title: '图库中还没有图片',
      message: '已添加的文件夹中没有发现图片。可以重新扫描，或添加新的照片文件夹。',
      actions: [
        { action: 'add', label: '添加照片文件夹', icon: 'folder-plus', primary: true },
        { action: 'rescan', label: '重新扫描', icon: 'refresh' },
      ],
    });
  }

  els.gallery.hidden = true;
  els.emptyState.hidden = false;
  els.emptyState.innerHTML = html;
}

function renderTimeline() {
  els.timelineList.innerHTML = timelineHtml(state.timeline, state.activeMonth);
}

function renderOcr() {
  const ocr = state.ocr;
  if (!ocr || !ocr.total) {
    els.ocrPill.hidden = true;
    return;
  }
  const pending = ocr.pending || 0;
  const processing = ocr.processing || 0;
  const done = ocr.done || 0;
  const failed = ocr.failed || 0;
  const total = ocr.total || 0;
  const remaining = pending + processing;
  const active = Boolean(ocr.active) || processing > 0 || ocr.state === 'queued';

  // 识别完成（或已中止）后收起进度提示，不在主页长期显示“文字识别完成”。
  if (!active && remaining === 0) {
    els.ocrPill.hidden = true;
    els.ocrPill.classList.remove('active', 'done', 'failed');
    return;
  }

  els.ocrPill.hidden = false;
  els.ocrPill.classList.toggle('active', active);
  els.ocrPill.classList.remove('done', 'failed');

  const label = active
    ? `文字识别中 ${done}/${total}`
    : `文字识别 ${done}/${total}`;
  els.ocrLabel.textContent = label;

  const processed = Math.min(total, done + failed);
  const pct = total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : 0;
  els.ocrProgressBar.style.width = `${pct}%`;

  const iconName = active ? 'loader' : 'scan-text';
  els.ocrIcon.innerHTML = icon(iconName);

  const parts = [];
  if (active && ocr.current) parts.push(`正在识别：${ocr.current}`);
  parts.push(`已识别 ${done} 张`);
  if (remaining > 0) parts.push(`待识别 ${remaining} 张`);
  if (failed > 0) parts.push(`失败 ${failed} 张`);
  els.ocrPill.title = parts.join(' · ');
}

function updateFooterStatus() {
  if (state.scanning.size > 0) {
    const first = [...state.scanning.values()][0];
    let text;
    if (state.scanning.size > 1) {
      text = `正在扫描 ${state.scanning.size} 个文件夹…`;
    } else {
      const name = first.folderName ? `「${first.folderName}」` : '';
      const progress = first.total ? ` ${first.processed || 0}/${first.total}` : '';
      text = `正在扫描${name}${progress}…`;
    }
    els.footerDot.classList.add('busy');
    els.footerStatusText.textContent = text;
    return;
  }
  const ocr = state.ocr;
  if (ocr && (ocr.active || (ocr.processing || 0) > 0 || ocr.state === 'queued')) {
    els.footerDot.classList.add('busy');
    els.footerStatusText.textContent = `正在识别图片文字 ${ocr.done || 0}/${ocr.total || 0}`;
    return;
  }
  if (state.rescanning) {
    els.footerDot.classList.add('busy');
    els.footerStatusText.textContent = '正在重新扫描全部文件夹…';
    return;
  }
  els.footerDot.classList.remove('busy');
  if (!state.folders.length) {
    els.footerStatusText.textContent = '还没有添加文件夹';
  } else if (state.stats) {
    const hidden = state.stats.hiddenImages || 0;
    els.footerStatusText.textContent = hidden > 0
      ? `已索引 ${state.stats.totalImages} 张图片 · 已隐藏 ${hidden} 张`
      : `已索引 ${state.stats.totalImages} 张图片`;
  } else {
    els.footerStatusText.textContent = '准备就绪';
  }
}

function updateTopProgress() {
  const bar = els.topProgressBar;
  const show = (pct, indeterminate) => {
    els.topProgress.hidden = false;
    els.topProgress.classList.toggle('indeterminate', Boolean(indeterminate));
    if (!indeterminate) bar.style.width = `${Math.max(0, Math.min(100, pct))}%`;
  };
  if (state.scanning.size > 0) {
    let total = 0;
    let processed = 0;
    let known = true;
    for (const scan of state.scanning.values()) {
      if (!scan.total) {
        known = false;
      } else {
        total += scan.total;
        processed += scan.processed || 0;
      }
    }
    if (known && total > 0) show((processed / total) * 100, false);
    else show(0, true);
    return;
  }
  if (state.rescanning) {
    show(0, true);
    return;
  }
  const ocr = state.ocr;
  if (ocr && (ocr.active || (ocr.processing || 0) > 0 || ocr.state === 'queued')) {
    const total = ocr.total || 0;
    if (total > 0) show((((ocr.done || 0) + (ocr.failed || 0)) / total) * 100, false);
    else show(0, true);
    return;
  }
  els.topProgress.hidden = true;
  els.topProgress.classList.remove('indeterminate');
}

function syncSelectionUi() {
  els.selectionBar.hidden = state.selected.size === 0;
  els.selCount.textContent = String(state.selected.size);
  syncHideActionUi();
  const cards = els.gallery.querySelectorAll('.card');
  for (const card of cards) {
    const id = Number(card.dataset.id);
    const selected = state.selected.has(id);
    card.classList.toggle('selected', selected);
    const check = card.querySelector('.card-check');
    if (check) {
      check.setAttribute('aria-checked', String(selected));
      check.setAttribute('aria-label', selected ? '取消选择' : '选择');
    }
  }
  const allSelected = state.images.length > 0 && state.selected.size === state.images.length;
  els.selectAllLabel.textContent = allSelected ? '取消全选' : '全选';
  els.selectAllBtn.disabled = state.images.length === 0;
  els.selectAllBtn.title = allSelected ? '取消选择当前列表中的全部图片' : '选择当前列表中的全部图片';
}

/* ------------------------------------------------------------------ */
/* Gallery card tag popover                                            */
/* ------------------------------------------------------------------ */

const cardTag = {
  id: null,
  busy: new Set(),
  submitting: false,
  draft: '',
  sig: '',
};

function cardTagImage() {
  if (cardTag.id == null) return null;
  return state.images.find((img) => img.id === cardTag.id) || null;
}

function cardTagRenderKey(img) {
  const tags = Array.isArray(state.tags) ? state.tags : [];
  const applied = (Array.isArray(img.tags) ? img.tags : []).map((tag) => tag.id);
  const busy = [...cardTag.busy].filter((key) => key.startsWith(`${cardTag.id}:`)).sort();
  return JSON.stringify([
    cardTag.id,
    tags.map((tag) => `${tag.id}:${tag.name}:${tag.color || ''}`),
    applied,
    busy,
    cardTag.submitting,
  ]);
}

function syncCardTagButtons() {
  for (const btn of els.gallery.querySelectorAll('[data-card-tag]')) {
    const active = cardTag.id != null && Number(btn.dataset.cardTag) === cardTag.id;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-expanded', String(active));
  }
}

function updateCardTagPopoverPosition() {
  const pop = els.cardTagPopover;
  if (!pop || pop.hidden || cardTag.id == null) return;
  const btn = els.gallery.querySelector(`[data-card-tag="${cardTag.id}"]`);
  if (!btn) return;
  const rect = btn.getBoundingClientRect();
  const margin = 10;
  const gap = 8;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const pw = pop.offsetWidth;
  const ph = pop.offsetHeight;
  let left = rect.right - pw;
  left = Math.max(margin, Math.min(left, vw - pw - margin));
  let top = rect.bottom + gap;
  if (top + ph > vh - margin) {
    const above = rect.top - gap - ph;
    top = above >= margin ? above : Math.max(margin, Math.min(top, vh - ph - margin));
  }
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
}

function renderCardTagPopover({ focusInput = false } = {}) {
  const pop = els.cardTagPopover;
  if (!pop || cardTag.id == null) return;
  const img = cardTagImage();
  if (!img) {
    closeCardTagPopover();
    return;
  }

  const active = document.activeElement;
  const inputHadFocus = active instanceof HTMLInputElement
    && active.matches('[data-card-tag-input]')
    && pop.contains(active);
  const selStart = inputHadFocus ? active.selectionStart : null;
  const selEnd = inputHadFocus ? active.selectionEnd : null;
  let focusChipId = null;
  let focusClose = false;
  if (active instanceof HTMLElement && pop.contains(active)) {
    if (active.matches('[data-card-tag-close]')) focusClose = true;
    else if (active.dataset.cardTagId) focusChipId = Number(active.dataset.cardTagId);
  }

  const tags = Array.isArray(state.tags) ? state.tags : [];
  const applied = new Set((Array.isArray(img.tags) ? img.tags : []).map((tag) => tag.id));
  const chips = tags.map((tag) => {
    const on = applied.has(tag.id);
    const busy = cardTag.busy.has(`${cardTag.id}:${tag.id}`);
    const label = `${on ? '移除' : '添加'}标签「${tag.name}」`;
    return `<button class="tag-pop-chip${on ? ' on' : ''}${busy ? ' busy' : ''}" type="button" data-card-tag-id="${tag.id}" aria-pressed="${on}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}"${busy ? ' aria-disabled="true"' : ''} style="--tc:${escapeHtml(tag.color || TAG_COLORS[0])}"><span class="opt-check">${icon(on ? 'check' : 'plus')}</span><span class="opt-name">${escapeHtml(tag.name)}</span></button>`;
  }).join('');
  const listHtml = tags.length
    ? chips
    : `<div class="tag-pop-empty">${icon('tag-plus')}<span>还没有标签，在下方新建一个并添加。</span></div>`;
  const busyCreate = cardTag.submitting;

  pop.innerHTML = `
    <div class="tag-pop-head">
      <div class="tag-pop-title">${icon('tag')}<span>图片标签</span></div>
      <button class="tag-pop-close" type="button" data-card-tag-close aria-label="关闭标签面板" title="关闭 (Esc)">${icon('x')}</button>
    </div>
    <div class="tag-pop-file" title="${escapeHtml(img.filename)}">${escapeHtml(img.filename)}</div>
    <div class="tag-pop-list" role="group" aria-label="全部标签，点击即可添加或移除">${listHtml}</div>
    <form class="tag-pop-new" data-card-tag-form>
      <input class="text-input tag-pop-input" type="text" data-card-tag-input maxlength="24" placeholder="新建标签并添加…" value="${escapeHtml(cardTag.draft)}" autocomplete="off" spellcheck="false" aria-label="新标签名称">
      <button class="btn btn-primary tag-pop-create${busyCreate ? ' busy' : ''}" type="submit" data-card-tag-create aria-label="新建并添加标签"${busyCreate ? ' aria-busy="true"' : ''}>${busyCreate ? '<span class="mini-spinner"></span>添加中' : `${icon('plus')}添加`}</button>
    </form>`;
  cardTag.sig = cardTagRenderKey(img);

  if (inputHadFocus || focusInput) {
    const input = pop.querySelector('[data-card-tag-input]');
    if (input) {
      input.focus({ preventScroll: true });
      const len = input.value.length;
      try {
        input.setSelectionRange(
          selStart != null ? Math.min(selStart, len) : len,
          selEnd != null ? Math.min(selEnd, len) : len
        );
      } catch {
        /* ignore */
      }
    }
  } else if (focusClose) {
    pop.querySelector('[data-card-tag-close]')?.focus({ preventScroll: true });
  } else if (focusChipId != null) {
    pop.querySelector(`[data-card-tag-id="${focusChipId}"]`)?.focus({ preventScroll: true });
  }
  updateCardTagPopoverPosition();
}

function openCardTagPopover(id) {
  const img = state.images.find((item) => item.id === id);
  if (!img) return;
  cardTag.id = id;
  cardTag.draft = '';
  cardTag.submitting = false;
  cardTag.sig = '';
  els.cardTagPopover.hidden = false;
  syncCardTagButtons();
  renderCardTagPopover();
  updateCardTagPopoverPosition();
}

function closeCardTagPopover({ restoreFocus = false } = {}) {
  const prevId = cardTag.id;
  cardTag.id = null;
  cardTag.draft = '';
  cardTag.submitting = false;
  cardTag.sig = '';
  if (els.cardTagPopover) {
    els.cardTagPopover.hidden = true;
    els.cardTagPopover.innerHTML = '';
  }
  syncCardTagButtons();
  if (restoreFocus && prevId != null) {
    els.gallery.querySelector(`[data-card-tag="${prevId}"]`)?.focus({ preventScroll: true });
  }
}

function toggleCardTag(id) {
  if (cardTag.id === id) closeCardTagPopover({ restoreFocus: true });
  else openCardTagPopover(id);
}

function syncCardTagAfterRender() {
  syncCardTagButtons();
  if (cardTag.id == null) return;
  const img = cardTagImage();
  const card = els.gallery.querySelector(`.card[data-id="${cardTag.id}"]`);
  if (!img || !card) {
    closeCardTagPopover();
    return;
  }
  if (els.cardTagPopover.hidden) els.cardTagPopover.hidden = false;
  if (cardTagRenderKey(img) !== cardTag.sig) renderCardTagPopover();
  else updateCardTagPopoverPosition();
}

function updateCardTagMeta(img) {
  const card = els.gallery.querySelector(`.card[data-id="${img.id}"]`);
  const meta = card?.querySelector('.card-meta');
  if (meta) meta.innerHTML = cardMetaHtml(img);
}

async function mutateCardTag(payload, successMessage, { busyTagId = null } = {}) {
  const img = cardTagImage();
  if (!img) return false;
  const targetId = img.id;
  const busyKey = busyTagId != null ? `${targetId}:${busyTagId}` : null;
  if (busyKey && cardTag.busy.has(busyKey)) return false;
  if (busyKey) {
    cardTag.busy.add(busyKey);
    if (cardTag.id === targetId) syncCardTagAfterRender();
  }
  try {
    const res = await api.imageTags(targetId, payload);
    const updatedTags = Array.isArray(res?.tags) ? res.tags : [];
    const target = state.images.find((item) => item.id === targetId);
    if (target) {
      target.tags = updatedTags;
      updateCardTagMeta(target);
    }
    try {
      await refreshMeta();
    } catch {
      /* refreshMeta reports its own failures */
    }
    showToast(els.toastRoot, successMessage, 'success');
    return true;
  } catch (err) {
    showToast(els.toastRoot, '更新标签失败', 'error', err?.message || '请稍后重试。');
    return false;
  } finally {
    if (busyKey) cardTag.busy.delete(busyKey);
    if (cardTag.id === targetId) syncCardTagAfterRender();
  }
}

function toggleCardTagById(tagId) {
  const img = cardTagImage();
  const tag = state.tags.find((item) => item.id === tagId);
  if (!img || !tag) return;
  if (cardTag.busy.has(`${img.id}:${tag.id}`)) return;
  const attached = (Array.isArray(img.tags) ? img.tags : []).some((item) => item.id === tag.id);
  if (attached) {
    mutateCardTag({ removeTagIds: [tag.id] }, `已移除标签「${tag.name}」`, { busyTagId: tag.id });
  } else {
    mutateCardTag({ addTagIds: [tag.id] }, `已添加标签「${tag.name}」`, { busyTagId: tag.id });
  }
}

async function submitCardTagCreate() {
  if (cardTag.submitting) return;
  const img = cardTagImage();
  if (!img) return;
  const targetId = img.id;
  const input = els.cardTagPopover.querySelector('[data-card-tag-input]');
  const name = (input ? input.value : cardTag.draft).replace(/\s+/g, ' ').trim();
  if (!name) {
    showToast(els.toastRoot, '请输入标签名称', 'info');
    input?.focus();
    return;
  }
  if (name.length > 24) {
    showToast(els.toastRoot, '标签名称不能超过 24 个字', 'error');
    input?.focus();
    return;
  }
  cardTag.draft = name;

  const existing = state.tags.find((tag) => tag.name.toLowerCase() === name.toLowerCase());
  if (existing) {
    const attached = (Array.isArray(img.tags) ? img.tags : []).some((tag) => tag.id === existing.id);
    if (attached) {
      showToast(els.toastRoot, '已存在同名标签', 'info', `标签「${existing.name}」已经在这张图片上了。`);
      input?.focus();
      input?.select();
      return;
    }
    const ok = await mutateCardTag({ addTagIds: [existing.id] }, `已添加标签「${existing.name}」`, { busyTagId: existing.id });
    if (ok && cardTag.id === targetId) {
      cardTag.draft = '';
      const again = els.cardTagPopover.querySelector('[data-card-tag-input]');
      if (again) {
        again.value = '';
        again.focus({ preventScroll: true });
      }
      syncCardTagAfterRender();
    }
    return;
  }

  cardTag.submitting = true;
  syncCardTagAfterRender();
  const color = TAG_COLORS[state.tags.length % TAG_COLORS.length];
  const ok = await mutateCardTag({ newTagName: name, newTagColor: color }, `已新建并添加标签「${name}」`);
  if (cardTag.id !== targetId) return;
  cardTag.submitting = false;
  if (ok) cardTag.draft = '';
  syncCardTagAfterRender();
  const again = els.cardTagPopover.querySelector('[data-card-tag-input]');
  if (again) {
    again.focus({ preventScroll: true });
    try {
      const len = again.value.length;
      again.setSelectionRange(len, len);
    } catch {
      /* ignore */
    }
  }
}

/* ------------------------------------------------------------------ */
/* Data loading                                                        */
/* ------------------------------------------------------------------ */

async function loadImages({ silent = false, scrollTop = false } = {}) {
  if (imagesController) imagesController.abort();
  const controller = new AbortController();
  imagesController = controller;
  const seq = ++imagesSeq;
  state.loading = true;
  if (!silent) {
    els.gallery.classList.add('is-loading');
    els.searchBox.classList.add('searching');
  }
  try {
    const data = await api.images(apiParams(), controller.signal);
    if (seq !== imagesSeq) return;
    state.images = Array.isArray(data.images) ? data.images : [];
    state.total = data.total ?? state.images.length;
    state.tokens = Array.isArray(data.tokens) ? data.tokens : [];
    state.timeline = Array.isArray(data.timeline) ? data.timeline : [];
    state.loaded = true;
    state.loading = false;

    const ids = new Set(state.images.map((img) => img.id));
    for (const id of [...state.selected]) {
      if (!ids.has(id)) state.selected.delete(id);
    }
    if (state.lastSelectedIndex >= state.images.length) state.lastSelectedIndex = -1;
    if (!state.timeline.some((item) => item.key === state.activeMonth)) {
      state.activeMonth = state.timeline[0]?.key ?? null;
    }

    els.gallery.classList.remove('is-loading');
    els.searchBox.classList.remove('searching');
    renderGallery();
    renderTimeline();
    renderHeader();
    renderFilterBar();
    renderEmptyState();
    syncSelectionUi();
    updateFooterStatus();
    if (scrollTop) window.scrollTo({ top: 0, behavior: 'auto' });
    requestAnimationFrame(updateScrollSpy);
  } catch (err) {
    if (err?.name === 'AbortError') return;
    if (seq !== imagesSeq) return;
    state.loading = false;
    state.loaded = true;
    els.gallery.classList.remove('is-loading');
    els.searchBox.classList.remove('searching');
    showToast(els.toastRoot, err?.message || '加载图片失败', 'error');
    renderHeader();
    renderFilterBar();
    updateFooterStatus();
    if (!state.images.length) {
      els.gallery.hidden = true;
      els.emptyState.hidden = false;
      els.emptyState.innerHTML = emptyHtml({
        iconName: 'warning',
        title: '加载图片失败',
        message: escapeHtml(err?.message || '无法加载图库，请确认 Photo Flow 服务仍在运行。'),
        actions: [{ action: 'rescan', label: '重试', icon: 'refresh', primary: true }],
      });
    }
  }
}

async function refreshMeta({ reload = false } = {}) {
  try {
    const [foldersRes, tagsRes, statsRes] = await Promise.all([api.folders(), api.tags(), api.stats()]);
    state.folders = Array.isArray(foldersRes.folders) ? foldersRes.folders : [];
    state.tags = Array.isArray(tagsRes.tags) ? tagsRes.tags : [];
    state.untaggedCount = tagsRes.untagged ?? 0;
    state.stats = statsRes;

    const nextScanning = new Map();
    for (const folder of state.folders) {
      if (folder.scanning) {
        nextScanning.set(
          folder.id,
          state.scanning.get(folder.id) || { folderName: folder.name, processed: 0, total: null }
        );
      }
    }
    state.scanning = nextScanning;

    let filterChanged = false;
    const f = state.filter;
    if (f.folderId != null && !state.folders.some((folder) => folder.id === f.folderId)) {
      f.folderId = null;
      f.dir = '';
      filterChanged = true;
    }
    if (f.tagId != null && !state.tags.some((tag) => tag.id === f.tagId)) {
      f.tagId = null;
      filterChanged = true;
    }
    if (filterChanged) {
      state.selected.clear();
      state.lastSelectedIndex = -1;
      syncUrl();
    }

    renderSidebar();
    renderHeader();
    renderFilterBar();
    renderOcr();
    updateFooterStatus();
    updateTopProgress();
    if (!state.images.length) renderEmptyState();
    if (filterChanged || reload) {
      await loadImages({ silent: true, scrollTop: filterChanged });
    }
    syncCardTagAfterRender();
  } catch (err) {
    console.warn('[photoflow] refreshMeta failed:', err);
    updateFooterStatus();
  }
}

const metaDebounced = debounce(() => {
  refreshMeta();
}, 220);
const imagesDebounced = debounce(() => {
  loadImages({ silent: true });
}, 280);

function scheduleLibraryRefresh() {
  metaDebounced();
  imagesDebounced();
  renderSidebar();
  updateFooterStatus();
  updateTopProgress();
  if (!state.images.length) renderEmptyState();
}

function scheduleSearchRefresh() {
  const delay = 900;
  if (searchRefreshTimer) return;
  const wait = Math.max(40, searchRefreshAt + delay - Date.now());
  searchRefreshTimer = window.setTimeout(() => {
    searchRefreshTimer = null;
    searchRefreshAt = Date.now();
    if (state.filter.q) loadImages({ silent: true });
  }, wait);
}

/* ------------------------------------------------------------------ */
/* OCR snapshots                                                       */
/* ------------------------------------------------------------------ */

function applyOcrSnapshot(ocr, { announce = true } = {}) {
  if (!ocr) return;
  state.ocr = ocr;
  if (state.stats) state.stats.ocr = ocr;
  const pending = ocr.pending || 0;
  const processing = ocr.processing || 0;
  const remaining = pending + processing;
  const activeNow = Boolean(ocr.active) || processing > 0 || ocr.state === 'queued';

  if (lastOcrActive && !activeNow && remaining === 0 && !ocrBatchAnnounced) {
    ocrBatchAnnounced = true;
    if (announce) {
      const failed = ocr.failed || 0;
      const done = ocr.done || 0;
      if (failed > 0) {
        showToast(els.toastRoot, `文字识别结束${done > 0 ? `，已完成 ${done} 张` : ''}`, 'info', `有 ${failed} 张图片识别失败，可在查看器中点击「重新识别」重试。`);
      } else if (done > 0) {
        showToast(els.toastRoot, `文字识别完成，共 ${done} 张图片`, 'success', '现在可以搜索图片中的文字了。');
      }
    }
    if (state.filter.q) scheduleSearchRefresh();
  }
  if (activeNow) ocrBatchAnnounced = false;
  if (!activeNow && remaining > 0) {
    // Queue drained unexpectedly; nothing else to do.
  }
  lastOcrActive = activeNow;

  renderOcr();
  renderFilterBar();
  renderHeader();
  updateFooterStatus();
  updateTopProgress();
}

/* ------------------------------------------------------------------ */
/* SSE                                                                 */
/* ------------------------------------------------------------------ */

function handleEvent(msg) {
  if (!msg || typeof msg !== 'object') return;
  switch (msg.type) {
    case 'hello': {
      if (msg.ocr) applyOcrSnapshot(msg.ocr, { announce: false });
      metaDebounced();
      break;
    }
    case 'scan': {
      const id = msg.folderId;
      if (msg.state === 'start') {
        state.scanning.set(id, { folderName: msg.folderName || '', processed: 0, total: null });
      } else if (msg.state === 'progress') {
        const prev = state.scanning.get(id) || { folderName: msg.folderName || '' };
        state.scanning.set(id, {
          ...prev,
          folderName: msg.folderName || prev.folderName || '',
          processed: msg.processed ?? prev.processed ?? 0,
          total: msg.total ?? prev.total ?? null,
        });
      } else if (msg.state === 'done' || msg.state === 'error') {
        state.scanning.delete(id);
        if (msg.state === 'error') {
          showToast(els.toastRoot, `扫描「${msg.folderName || '文件夹'}」时出错`, 'error', msg.error || '');
        }
        scheduleLibraryRefresh();
      }
      renderSidebar();
      updateFooterStatus();
      updateTopProgress();
      if (!state.images.length) renderEmptyState();
      break;
    }
    case 'ocr': {
      applyOcrSnapshot(msg);
      if (state.filter.q) scheduleSearchRefresh();
      break;
    }
    case 'image-ocr': {
      const id = Number(msg.id);
      const img = state.images.find((item) => item.id === id);
      if (img) {
        img.ocr_status = msg.ocr_status;
        img.has_ocr_text = Boolean(msg.has_text);
      }
      if (state.filter.q) scheduleSearchRefresh();
      break;
    }
    case 'library': {
      scheduleLibraryRefresh();
      break;
    }
    default:
      break;
  }
}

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
    handleEvent(msg);
  };
}

/* ------------------------------------------------------------------ */
/* Selection                                                           */
/* ------------------------------------------------------------------ */

function toggleSelection(id, index) {
  if (state.selected.has(id)) state.selected.delete(id);
  else state.selected.add(id);
  state.lastSelectedIndex = index;
  syncSelectionUi();
}

function selectRangeTo(index) {
  if (!state.images.length) return;
  const anchor = state.lastSelectedIndex < 0 ? index : state.lastSelectedIndex;
  const start = Math.max(0, Math.min(anchor, index));
  const end = Math.min(state.images.length - 1, Math.max(anchor, index));
  for (let i = start; i <= end; i += 1) state.selected.add(state.images[i].id);
  state.lastSelectedIndex = index;
  syncSelectionUi();
}

function clearSelectionState(render = true) {
  state.selected.clear();
  state.lastSelectedIndex = -1;
  if (render) syncSelectionUi();
}

/* ------------------------------------------------------------------ */
/* Filtering                                                           */
/* ------------------------------------------------------------------ */

function commitFilters({ clearSelection = true, scrollTop = true } = {}) {
  syncUrl();
  els.searchInput.value = state.filter.q;
  els.searchClear.hidden = !state.filter.q;
  if (clearSelection) clearSelectionState(false);
  renderSidebar();
  renderHeader();
  renderFilterBar();
  if (clearSelection) {
    els.selectionBar.hidden = true;
    els.selCount.textContent = '0';
  }
  closeMobileSidebar();
  loadImages({ scrollTop });
}

function setFolderFilter(folderId, dir = '') {
  const f = state.filter;
  const nextDir = normalizeDir(dir);
  if (f.folderId === folderId && f.dir === nextDir && f.tagId == null && !f.untagged && !f.hidden) return;
  f.folderId = folderId;
  f.dir = nextDir;
  f.tagId = null;
  f.untagged = false;
  f.hidden = false;
  commitFilters({ clearSelection: true, scrollTop: true });
}

function selectTagFilter(tagValue) {
  const f = state.filter;
  const isUntagged = tagValue === 'untagged';
  const already = !f.hidden && (
    isUntagged
      ? f.untagged && f.folderId == null
      : !f.untagged && f.tagId === tagValue && f.folderId == null
  );
  if (already) {
    f.tagId = null;
    f.untagged = false;
  } else {
    f.folderId = null;
    f.dir = '';
    f.hidden = false;
    f.tagId = isUntagged ? null : tagValue;
    f.untagged = isUntagged;
  }
  commitFilters({ clearSelection: true, scrollTop: true });
}

function selectHiddenFilter() {
  const f = state.filter;
  if (f.hidden) {
    f.hidden = false;
  } else {
    f.hidden = true;
    f.folderId = null;
    f.dir = '';
    f.tagId = null;
    f.untagged = false;
  }
  commitFilters({ clearSelection: true, scrollTop: true });
}

function clearScopeFilter() {
  const f = state.filter;
  if (f.folderId == null && f.tagId == null && !f.untagged && !f.hidden) return;
  f.folderId = null;
  f.dir = '';
  f.tagId = null;
  f.untagged = false;
  f.hidden = false;
  commitFilters({ clearSelection: true, scrollTop: true });
}

function clearFilter(key) {
  const f = state.filter;
  if (key === 'all') {
    f.folderId = null;
    f.dir = '';
    f.tagId = null;
    f.untagged = false;
    f.hidden = false;
    f.q = '';
  } else if (key === 'folder') {
    f.folderId = null;
    f.dir = '';
  } else if (key === 'tag') {
    f.tagId = null;
    f.untagged = false;
  } else if (key === 'hidden') {
    f.hidden = false;
  } else if (key === 'q') {
    f.q = '';
  } else {
    return;
  }
  debouncedSearch.cancel();
  commitFilters({ clearSelection: true, scrollTop: true });
}

function clearSearchOnly() {
  debouncedSearch.cancel();
  if (!state.filter.q) return;
  state.filter.q = '';
  commitFilters({ clearSelection: true, scrollTop: true });
}

/* ------------------------------------------------------------------ */
/* Timeline scrolling                                                  */
/* ------------------------------------------------------------------ */

function setActiveMonth(key) {
  if (state.activeMonth === key) return;
  state.activeMonth = key;
  for (const btn of els.timelineList.querySelectorAll('.tl-item')) {
    btn.classList.toggle('active', btn.dataset.month === key);
  }
  const active = els.timelineList.querySelector('.tl-item.active');
  if (active) {
    const list = els.timelineList;
    const top = active.offsetTop;
    const bottom = top + active.offsetHeight;
    if (top < list.scrollTop + 24 || bottom > list.scrollTop + list.clientHeight - 24) {
      list.scrollTop = Math.max(0, top - list.clientHeight / 2);
    }
  }
}

function updateScrollSpy() {
  const sections = els.gallery.querySelectorAll('.month-section');
  if (!sections.length) return;
  if (Date.now() < state.scrollSpyLockUntil) return;
  const line = 68 + 96;
  let current = sections[0];
  for (const section of sections) {
    if (section.getBoundingClientRect().top <= line) current = section;
    else break;
  }
  const doc = document.documentElement;
  if (window.innerHeight + window.scrollY >= doc.scrollHeight - 4) {
    current = sections[sections.length - 1];
  }
  setActiveMonth(current.dataset.month);
}

function onWindowScroll() {
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0;
    updateScrollSpy();
  });
}

/* ------------------------------------------------------------------ */
/* Mobile sidebar                                                      */
/* ------------------------------------------------------------------ */

function openMobileSidebar() {
  els.sidebar.classList.add('open');
  els.sidebarScrim.hidden = false;
  els.sidebarScrim.classList.add('show');
}

function closeMobileSidebar() {
  if (!els.sidebar.classList.contains('open') && els.sidebarScrim.hidden) return;
  els.sidebar.classList.remove('open');
  els.sidebarScrim.classList.remove('show');
  els.sidebarScrim.hidden = true;
}

/* ------------------------------------------------------------------ */
/* Actions: folders, tags, batch operations                            */
/* ------------------------------------------------------------------ */

async function openAddFolderDialog() {
  const out = await folderDialog(els.modalRoot, {
    mode: 'add',
    initialPath: '',
    onSubmit: async (dest) => api.addFolder(dest),
  });
  if (!out) return;
  const folder = out.result?.folder;
  showToast(
    els.toastRoot,
    `已添加文件夹「${folder?.name || out.path}」`,
    'success',
    '正在扫描其中的图片并在后台识别文字。'
  );
  await refreshMeta();
  scheduleLibraryRefresh();
}

async function openNewTagDialog() {
  const submitted = await newTagDialog(els.modalRoot, {
    title: '新建标签',
    subtitle: '创建一个新标签，之后可以在图片上批量添加它。',
    onSubmit: async ({ name, color }) => {
      await api.createTag(name, color);
    },
  });
  if (!submitted) return;
  showToast(els.toastRoot, `已创建标签「${submitted.name}」`, 'success', '勾选图片后点击「标签」即可批量添加。');
  await refreshMeta();
  scheduleLibraryRefresh();
}

async function openDeleteTagConfirm(tagId) {
  const tag = state.tags.find((item) => item.id === tagId);
  if (!tag) return;
  const out = await confirmDialog(els.modalRoot, {
    title: '删除标签',
    iconName: 'trash',
    danger: true,
    messageHtml: `确定要删除标签「${escapeHtml(tag.name)}」吗？`,
    detailHtml: tag.count > 0
      ? `该标签会从 ${tag.count} 张图片上移除，图片本身不会被删除。`
      : '这个标签还没有被任何图片使用。',
    confirmLabel: '删除标签',
    busyLabel: '正在删除…',
    onSubmit: async () => api.deleteTag(tag.id),
  });
  if (!out) return;
  if (state.filter.tagId === tag.id) {
    state.filter.tagId = null;
    clearSelectionState(false);
    syncUrl();
    await refreshMeta({ reload: true });
  } else {
    await refreshMeta();
    scheduleLibraryRefresh();
  }
  showToast(els.toastRoot, `已删除标签「${tag.name}」`, 'success');
}

async function openRemoveFolderConfirm(folderId) {
  const folder = state.folders.find((item) => item.id === folderId);
  if (!folder) return;
  const scan = state.scanning.get(folder.id);
  if (scan) {
    showToast(els.toastRoot, `「${folder.name}」正在扫描中`, 'info', '请等待扫描结束后再移除。');
    return;
  }
  const out = await confirmDialog(els.modalRoot, {
    title: '移除文件夹',
    iconName: 'folder',
    danger: true,
    messageHtml: `要从图库中移除文件夹「${escapeHtml(folder.name)}」吗？`,
    detailHtml: '只会移除 Photo Flow 的索引与缩略图缓存，<strong>不会删除磁盘上的任何照片文件</strong>。',
    previewHtml: `${escapeHtml(folder.path)}<br>共 ${folder.count ?? 0} 张图片`,
    confirmLabel: '移除文件夹',
    busyLabel: '正在移除…',
    onSubmit: async () => api.removeFolder(folder.id),
  });
  if (!out) return;

  const wasActive = state.filter.folderId === folder.id;
  if (wasActive) {
    state.filter.folderId = null;
    state.filter.dir = '';
    clearSelectionState(false);
    syncUrl();
  }
  showToast(
    els.toastRoot,
    `已移除文件夹「${folder.name}」`,
    'success',
    (folder.count ? `已从图库索引中移除 ${folder.count} 张图片，` : '') + '磁盘上的照片文件保持不变。'
  );
  await refreshMeta({ reload: wasActive });
  scheduleLibraryRefresh();
}

async function rescanNow() {
  if (state.rescanning) return;
  if (!state.folders.length) {
    showToast(els.toastRoot, '还没有添加文件夹', 'info', '请先添加一个照片文件夹。');
    return;
  }
  state.rescanning = true;
  els.refreshBtn.classList.add('spinning');
  els.refreshBtn.disabled = true;
  updateFooterStatus();
  updateTopProgress();
  try {
    await api.rescan();
    showToast(els.toastRoot, '已重新扫描全部文件夹', 'success');
  } catch (err) {
    showToast(els.toastRoot, '重新扫描失败', 'error', err?.message || '');
  } finally {
    state.rescanning = false;
    els.refreshBtn.classList.remove('spinning');
    els.refreshBtn.disabled = false;
    await refreshMeta({ reload: true });
    updateFooterStatus();
    updateTopProgress();
  }
}

async function openBatchTagModal() {
  const selectedImages = state.images.filter((img) => state.selected.has(img.id));
  if (!selectedImages.length) return;
  const usage = new Map();
  for (const img of selectedImages) {
    for (const tag of img.tags || []) {
      usage.set(tag.id, (usage.get(tag.id) || 0) + 1);
    }
  }
  const out = await tagModal(els.modalRoot, {
    images: selectedImages,
    tags: state.tags,
    usage,
    onSubmit: async (payload) => api.batchTags(payload),
  });
  if (!out) return;
  const res = out.result || {};
  const added = res.linksAdded || 0;
  const removed = res.linksRemoved || 0;
  if (added === 0 && removed === 0) {
    showToast(els.toastRoot, '标签没有变化', 'info', '所选图片已经带有这些标签，或本来就没有要移除的标签。');
  } else {
    const parts = [];
    if (added > 0) parts.push(`新增 ${added} 处标签`);
    if (removed > 0) parts.push(`移除 ${removed} 处标签`);
    showToast(els.toastRoot, `已更新 ${res.images || selectedImages.length} 张图片的标签`, 'success', parts.join(' · '));
  }
  await refreshMeta();
  await loadImages({ silent: true });
}

async function openBatchFolderAction(mode) {
  const ids = [...state.selected];
  if (!ids.length) return;
  const out = await folderDialog(els.modalRoot, {
    mode,
    initialPath: getLastDest(),
    count: ids.length,
    onSubmit: async (destination) => {
      const payload = { ids, destination };
      const result = mode === 'copy' ? await api.batchCopy(payload) : await api.batchMove(payload);
      setLastDest(destination);
      return result;
    },
  });
  if (!out) return;
  const res = out.result || {};
  const failed = Array.isArray(res.failed) ? res.failed : [];
  const failText = failed.length ? `${failed.length} 张失败：${failed[0].filename}（${failed[0].error}）` : '';

  if (mode === 'copy') {
    const copied = res.copied || 0;
    if (copied > 0) {
      const detail = [
        res.renamed ? `其中 ${res.renamed} 张因重名自动改名` : '',
        `目标：${res.destination || out.path}`,
        res.insideLibrary ? '已纳入图库索引' : '',
        failText,
      ].filter(Boolean).join(' · ');
      showToast(els.toastRoot, `已复制 ${copied} 张图片`, failed.length ? 'info' : 'success', detail);
    }
    if (failed.length > 0) {
      showToast(
        els.toastRoot,
        copied > 0 ? `${failed.length} 张图片复制失败` : `复制失败（${failed.length} 张）`,
        'error',
        failText
      );
    }
    await refreshMeta({ reload: Boolean(res.insideLibrary) });
    if (!res.insideLibrary) scheduleLibraryRefresh();
    return;
  }

  const moved = res.moved || 0;
  const skipped = res.skipped || 0;
  if (moved > 0) {
    const detail = [
      res.renamed ? `其中 ${res.renamed} 张因重名自动改名` : '',
      skipped ? `${skipped} 张原本就在目标文件夹` : '',
      `目标：${res.destination || out.path}`,
      res.insideLibrary ? '已更新到新位置' : '已从图库索引中移出',
      failText,
    ].filter(Boolean).join(' · ');
    showToast(els.toastRoot, `已移动 ${moved} 张图片`, failed.length ? 'info' : 'success', detail);
  } else if (skipped > 0 && failed.length === 0) {
    showToast(els.toastRoot, '图片已在目标文件夹中', 'info', `${skipped} 张图片原本就在该文件夹，无需移动。`);
  }
  if (failed.length > 0) {
    showToast(
      els.toastRoot,
      moved > 0 ? `${failed.length} 张图片移动失败` : `移动失败（${failed.length} 张）`,
      'error',
      failText
    );
  }
  clearSelectionState(false);
  await refreshMeta({ reload: true });
}

async function openBatchDeleteConfirm() {
  const selectedImages = state.images.filter((img) => state.selected.has(img.id));
  if (!selectedImages.length) return;
  const n = selectedImages.length;
  const names = selectedImages.slice(0, 5).map((img) => escapeHtml(img.filename));
  const preview = names.join('<br>') + (n > 5 ? `<br>…以及另外 ${n - 5} 张` : '');
  const out = await confirmDialog(els.modalRoot, {
    title: `删除 ${n} 张图片？`,
    iconName: 'trash',
    danger: true,
    messageHtml: `选中的 ${n} 张图片会被移入系统回收站，同时从 Photo Flow 图库中移除。`,
    detailHtml: '在 Windows 上文件会进入回收站，之后仍可从回收站还原；对应的缩略图缓存会一并清理。',
    previewHtml: preview,
    confirmLabel: '移入回收站并删除',
    busyLabel: '正在删除…',
    onSubmit: async () => api.batchDelete({ ids: selectedImages.map((img) => img.id) }),
  });
  if (!out) return;
  const res = out.result || {};
  const deleted = res.deleted || 0;
  const failed = Array.isArray(res.failed) ? res.failed : [];
  if (deleted > 0) {
    const detail = failed.length
      ? `${failed.length} 张删除失败：${failed[0].filename}（${failed[0].error}）`
      : res.recycleBin ? '可在系统回收站中还原这些照片。' : '图库索引与缩略图缓存已同步清理。';
    showToast(
      els.toastRoot,
      res.recycleBin ? `已将 ${deleted} 张图片移入回收站` : `已删除 ${deleted} 张图片`,
      failed.length ? 'info' : 'success',
      detail
    );
  }
  if (failed.length > 0) {
    showToast(
      els.toastRoot,
      deleted > 0 ? `${failed.length} 张图片删除失败` : `删除失败（${failed.length} 张）`,
      'error',
      `${failed[0].filename}：${failed[0].error || '请检查文件是否被其他程序占用'}`
    );
  }
  await refreshMeta({ reload: true });
}

async function hideSelectedImages() {
  if (state.hiding) return;
  const ids = [...state.selected];
  if (!ids.length) return;
  const hide = !state.filter.hidden;
  const requested = ids.length;
  state.hiding = true;
  syncHideActionUi();
  try {
    const res = await api.batchHide({ ids, hidden: hide });
    const count = Number.isFinite(res?.updated) ? res.updated : requested;
    clearSelectionState();
    await refreshMeta({ reload: true });
    if (hide) {
      showToast(els.toastRoot, `已隐藏 ${count} 张图片`, 'success', '可在左侧「已隐藏」中查看或取消隐藏。');
    } else {
      showToast(els.toastRoot, `已取消隐藏 ${count} 张图片`, 'success', '这些图片已回到「全部图片」。');
    }
  } catch (err) {
    showToast(els.toastRoot, hide ? '隐藏图片失败' : '取消隐藏失败', 'error', err?.message || '请稍后重试。');
  } finally {
    state.hiding = false;
    syncHideActionUi();
  }
}

function handleBatch(action) {
  if (action === 'tag') openBatchTagModal();
  else if (action === 'copy') openBatchFolderAction('copy');
  else if (action === 'move') openBatchFolderAction('move');
  else if (action === 'hide') hideSelectedImages();
  else if (action === 'delete') openBatchDeleteConfirm();
  else if (action === 'clear') clearSelectionState();
}

function handleEmptyAction(action) {
  if (action === 'add') {
    openAddFolderDialog();
  } else if (action === 'rescan') {
    if (!state.folders.length) openAddFolderDialog();
    else rescanNow();
  } else if (action === 'clear-filters') {
    clearFilter('all');
  } else if (action === 'clear-search') {
    clearSearchOnly();
  } else if (action === 'folder-root') {
    if (state.filter.folderId != null) setFolderFilter(state.filter.folderId, '');
  } else if (action === 'focus-search') {
    els.searchInput.focus();
    els.searchInput.select();
  }
}

/* ------------------------------------------------------------------ */
/* Search                                                              */
/* ------------------------------------------------------------------ */

const debouncedSearch = debounce(() => {
  const raw = els.searchInput.value.replace(/\s+/g, ' ').trim().slice(0, 200);
  if (raw === state.filter.q) return;
  state.filter.q = raw;
  commitFilters({ clearSelection: true, scrollTop: true });
}, 320);

function submitSearch() {
  debouncedSearch.cancel();
  const raw = els.searchInput.value.replace(/\s+/g, ' ').trim().slice(0, 200);
  if (raw === state.filter.q) {
    els.searchInput.value = state.filter.q;
    return;
  }
  state.filter.q = raw;
  commitFilters({ clearSelection: true, scrollTop: true });
}

/* ------------------------------------------------------------------ */
/* Event bindings                                                      */
/* ------------------------------------------------------------------ */

function bindEvents() {
  // Mobile sidebar
  els.sidebarToggle.addEventListener('click', () => {
    if (els.sidebar.classList.contains('open')) closeMobileSidebar();
    else openMobileSidebar();
  });
  els.sidebarScrim.addEventListener('click', closeMobileSidebar);

  // Search
  els.searchInput.addEventListener('input', () => {
    els.searchClear.hidden = !els.searchInput.value;
    els.searchBox.classList.add('searching');
    debouncedSearch();
  });
  els.searchInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (els.searchInput.value) {
        els.searchInput.value = '';
        els.searchClear.hidden = true;
        debouncedSearch.cancel();
        if (state.filter.q) {
          state.filter.q = '';
          commitFilters({ clearSelection: true, scrollTop: true });
        }
      } else {
        els.searchInput.blur();
      }
    }
  });
  els.searchForm.addEventListener('submit', (event) => {
    event.preventDefault();
    submitSearch();
    els.searchInput.blur();
  });
  els.searchClear.addEventListener('click', () => {
    els.searchInput.value = '';
    els.searchClear.hidden = true;
    debouncedSearch.cancel();
    if (state.filter.q) {
      state.filter.q = '';
      commitFilters({ clearSelection: true, scrollTop: true });
    }
    els.searchInput.focus();
  });

  // Top actions
  els.addFolderBtn.addEventListener('click', openAddFolderDialog);
  els.sideAddFolder.addEventListener('click', openAddFolderDialog);
  els.sideAddTag.addEventListener('click', openNewTagDialog);
  els.refreshBtn.addEventListener('click', rescanNow);

  // Sidebar: library nav, folder tree, tags
  els.navAll.addEventListener('click', () => {
    clearScopeFilter();
    closeMobileSidebar();
  });
  els.navHidden.addEventListener('click', () => {
    selectHiddenFilter();
    closeMobileSidebar();
  });
  els.folderTree.addEventListener('click', (event) => {
    const toggle = event.target.closest('[data-tree-toggle]');
    if (toggle) {
      const key = toggle.dataset.treeToggle;
      if (state.collapsed.has(key)) state.collapsed.delete(key);
      else state.collapsed.add(key);
      renderSidebar();
      return;
    }
    const remove = event.target.closest('[data-remove-folder]');
    if (remove) {
      event.stopPropagation();
      openRemoveFolderConfirm(Number(remove.dataset.removeFolder));
      return;
    }
    const main = event.target.closest('.tree-main');
    if (main) {
      setFolderFilter(Number(main.dataset.folderId), main.dataset.dir || '');
    }
  });
  els.tagList.addEventListener('click', (event) => {
    const del = event.target.closest('[data-delete-tag]');
    if (del) {
      event.stopPropagation();
      openDeleteTagConfirm(Number(del.dataset.deleteTag));
      return;
    }
    const main = event.target.closest('[data-tag-filter]');
    if (!main) return;
    const raw = main.dataset.tagFilter;
    selectTagFilter(raw === 'untagged' ? 'untagged' : Number(raw));
  });

  // Header
  els.breadcrumb.addEventListener('click', (event) => {
    const all = event.target.closest('[data-crumb="all"]');
    if (all) {
      clearScopeFilter();
      return;
    }
    const crumb = event.target.closest('[data-crumb-folder]');
    if (crumb) {
      setFolderFilter(Number(crumb.dataset.crumbFolder), crumb.dataset.dir || '');
    }
  });
  els.sortSelect.addEventListener('change', () => {
    const value = els.sortSelect.value;
    if (!SORTS.has(value) || value === state.filter.sort) return;
    state.filter.sort = value;
    syncUrl();
    loadImages({ silent: false, scrollTop: true });
  });
  els.selectAllBtn.addEventListener('click', () => {
    if (!state.images.length) return;
    const allSelected = state.selected.size === state.images.length;
    if (allSelected) {
      clearSelectionState();
    } else {
      state.selected = new Set(state.images.map((img) => img.id));
      state.lastSelectedIndex = state.images.length - 1;
      syncSelectionUi();
    }
  });

  // Filter bar / empty state / timeline / selection bar
  els.filterBar.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-clear-filter]');
    if (!btn) return;
    clearFilter(btn.dataset.clearFilter);
  });
  els.emptyState.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-empty-action]');
    if (!btn) return;
    handleEmptyAction(btn.dataset.emptyAction);
  });
  els.timelineList.addEventListener('click', (event) => {
    const btn = event.target.closest('.tl-item');
    if (!btn) return;
    const key = btn.dataset.month;
    const section = els.gallery.querySelector(`.month-section[data-month="${CSS.escape(key)}"]`);
    if (!section) return;
    state.scrollSpyLockUntil = Date.now() + 800;
    setActiveMonth(key);
    section.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  els.selectionBar.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-batch]');
    if (!btn) return;
    handleBatch(btn.dataset.batch);
  });

  // Gallery: selection, card tag popover, media loading state
  els.gallery.addEventListener('click', (event) => {
    const tagBtn = event.target.closest('[data-card-tag]');
    if (tagBtn) {
      event.preventDefault();
      event.stopPropagation();
      toggleCardTag(Number(tagBtn.dataset.cardTag));
      return;
    }
    const tagCorner = event.target.closest('.card-tag-corner');
    if (tagCorner) {
      event.preventDefault();
      const card = tagCorner.closest('.card');
      const id = Number(card?.dataset.id);
      const index = state.images.findIndex((img) => img.id === id);
      if (index < 0) return;
      if (event.ctrlKey || event.metaKey || event.shiftKey) {
        if (event.shiftKey) selectRangeTo(index);
        else toggleSelection(id, index);
        return;
      }
      card.querySelector('a.card-link')?.click();
      return;
    }
    const check = event.target.closest('.card-check');
    if (check) {
      event.preventDefault();
      event.stopPropagation();
      const id = Number(check.dataset.check);
      const index = state.images.findIndex((img) => img.id === id);
      if (index < 0) return;
      if (event.shiftKey) selectRangeTo(index);
      else toggleSelection(id, index);
      return;
    }
    const link = event.target.closest('a.card-link');
    if (link && (event.ctrlKey || event.metaKey || event.shiftKey)) {
      event.preventDefault();
      const card = link.closest('.card');
      const id = Number(card?.dataset.id);
      const index = state.images.findIndex((img) => img.id === id);
      if (index < 0) return;
      if (event.shiftKey) selectRangeTo(index);
      else toggleSelection(id, index);
    }
  });
  els.gallery.addEventListener('load', (event) => {
    const img = event.target;
    if (img instanceof HTMLImageElement && img.closest('.card-media')) {
      img.closest('.card-media').classList.add('loaded');
    }
  }, true);
  els.gallery.addEventListener('error', (event) => {
    const img = event.target;
    if (img instanceof HTMLImageElement && img.closest('.card-media')) showMediaError(img);
  }, true);

  // Gallery card tag popover
  els.cardTagPopover.addEventListener('click', (event) => {
    if (event.target.closest('[data-card-tag-close]')) {
      closeCardTagPopover({ restoreFocus: true });
      return;
    }
    const chip = event.target.closest('[data-card-tag-id]');
    if (chip) {
      event.preventDefault();
      toggleCardTagById(Number(chip.dataset.cardTagId));
    }
  });
  els.cardTagPopover.addEventListener('input', (event) => {
    if (event.target instanceof HTMLInputElement && event.target.matches('[data-card-tag-input]')) {
      cardTag.draft = event.target.value;
    }
  });
  els.cardTagPopover.addEventListener('submit', (event) => {
    if (!event.target.matches('[data-card-tag-form]')) return;
    event.preventDefault();
    submitCardTagCreate();
  });
  document.addEventListener('pointerdown', (event) => {
    if (cardTag.id == null) return;
    const target = event.target;
    if (target instanceof Element && (target.closest('#cardTagPopover') || target.closest('[data-card-tag]'))) return;
    closeCardTagPopover();
  });

  window.addEventListener('scroll', () => {
    onWindowScroll();
    if (cardTag.id != null) updateCardTagPopoverPosition();
  }, { passive: true });
  window.addEventListener('resize', () => {
    onWindowScroll();
    if (cardTag.id != null) updateCardTagPopoverPosition();
  }, { passive: true });
  window.addEventListener('popstate', () => {
    if (els.modalRoot.querySelector('.modal-overlay')) return;
    parseUrlIntoState();
    commitFilters({ clearSelection: true, scrollTop: true });
  });

  // Global shortcuts
  document.addEventListener('keydown', (event) => {
    if (!event.isComposing && event.key === 'Escape' && cardTag.id != null && !els.modalRoot.querySelector('.modal-overlay')) {
      event.preventDefault();
      closeCardTagPopover({ restoreFocus: true });
      return;
    }
    const mod = event.ctrlKey || event.metaKey;
    if (mod && !event.altKey && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      els.searchInput.focus();
      els.searchInput.select();
      return;
    }
    if (els.modalRoot.querySelector('.modal-overlay')) return;
    const target = event.target;
    const typing = target instanceof HTMLElement
      && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
    if (typing) return;
    if (event.key === '/' && !mod) {
      event.preventDefault();
      els.searchInput.focus();
      els.searchInput.select();
      return;
    }
    if (mod && !event.altKey && event.key.toLowerCase() === 'a' && state.images.length) {
      const selection = window.getSelection();
      if (selection && selection.toString().length > 0) return;
      event.preventDefault();
      state.selected = new Set(state.images.map((img) => img.id));
      state.lastSelectedIndex = state.images.length - 1;
      syncSelectionUi();
      return;
    }
    if (event.key === 'Escape') {
      if (els.sidebar.classList.contains('open')) {
        closeMobileSidebar();
      } else if (state.selected.size > 0) {
        clearSelectionState();
      }
    }
  });
}

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

async function init() {
  parseUrlIntoState();
  els.searchInput.value = state.filter.q;
  els.searchClear.hidden = !state.filter.q;
  els.sortSelect.value = state.filter.sort;
  if (els.searchKbd) els.searchKbd.textContent = isMacPlatform() ? '⌘ K' : 'Ctrl K';

  bindEvents();
  els.emptyState.hidden = false;
  els.emptyState.innerHTML = loadingHtml();
  els.gallery.hidden = true;
  renderSidebar();
  renderOcr();
  updateFooterStatus();
  updateTopProgress();

  connectEvents();

  await refreshMeta();
  await loadImages({ silent: false, scrollTop: false });
}

init().catch((err) => {
  console.error('[photoflow] init failed:', err);
  showToast(els.toastRoot, 'Photo Flow 初始化失败', 'error', err?.message || '请刷新页面重试');
});
