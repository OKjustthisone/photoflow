import { icon, escapeHtml, TAG_COLORS } from './ui.js';
import { api } from './api.js';

let modalSeq = 0;

/**
 * Low-level modal shell shared by all dialogs.
 * Returns handles for closing, showing errors and toggling busy state.
 */
function openModal(root, options) {
  const {
    title,
    subtitle = '',
    size = '',
    bodyHtml = '',
    footHtml = '',
    dismissible = true,
  } = options;

  modalSeq += 1;
  const titleId = `modalTitle${modalSeq}`;
  const previousFocus = document.activeElement;
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal${size ? ` modal-${size}` : ''}" role="dialog" aria-modal="true" aria-labelledby="${titleId}">
      <div class="modal-head">
        <div class="modal-head-main">
          <h2 class="modal-title" id="${titleId}">${title}</h2>
          ${subtitle ? `<p class="modal-subtitle">${subtitle}</p>` : ''}
        </div>
        <button class="icon-btn modal-close" type="button" data-modal-close aria-label="关闭">${icon('x')}</button>
      </div>
      <div class="modal-body">${bodyHtml}</div>
      ${footHtml ? `<div class="modal-foot">${footHtml}</div>` : ''}
    </div>`;

  root.appendChild(overlay);
  document.body.classList.add('modal-open');

  const modalEl = overlay.querySelector('.modal');
  const bodyEl = overlay.querySelector('.modal-body');
  const primaryBtn = overlay.querySelector('[data-modal-primary]');
  const closeBtn = overlay.querySelector('[data-modal-close]');
  const errorEl = overlay.querySelector('.modal-error');
  let idlePrimaryHtml = primaryBtn ? primaryBtn.innerHTML : '';
  let closed = false;
  let busy = false;
  let primaryAllowed = primaryBtn ? !primaryBtn.disabled : true;

  function setError(message) {
    if (!errorEl) return;
    errorEl.textContent = message || '';
    errorEl.classList.toggle('show', Boolean(message));
    if (message) errorEl.scrollIntoView({ block: 'nearest' });
  }

  function applyPrimaryState() {
    if (!primaryBtn) return;
    if (busy) {
      primaryBtn.disabled = true;
      primaryBtn.innerHTML = `<span class="btn-spinner"></span>${escapeHtml(primaryBtn.dataset.busyLabel || '处理中…')}`;
    } else {
      primaryBtn.disabled = !primaryAllowed;
      primaryBtn.innerHTML = idlePrimaryHtml;
    }
  }

  function setPrimaryEnabled(enabled) {
    primaryAllowed = Boolean(enabled);
    applyPrimaryState();
  }

  function setBusy(nextBusy) {
    busy = Boolean(nextBusy);
    for (const btn of overlay.querySelectorAll('[data-modal-close], [data-modal-cancel]')) {
      btn.disabled = busy;
      btn.style.opacity = busy ? '0.5' : '';
    }
    if (closeBtn) closeBtn.style.pointerEvents = busy ? 'none' : '';
    applyPrimaryState();
  }

  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      if (busy || !dismissible) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  };
  document.addEventListener('keydown', onKeyDown, true);

  overlay.addEventListener('mousedown', (event) => {
    if (event.target === overlay && dismissible && !busy) close();
  });
  if (closeBtn) closeBtn.addEventListener('click', () => close());

  function close() {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKeyDown, true);
    overlay.classList.remove('show');
    setTimeout(() => {
      overlay.remove();
      if (!root.querySelector('.modal-overlay')) document.body.classList.remove('modal-open');
    }, 210);
    if (previousFocus && typeof previousFocus.focus === 'function' && previousFocus.isConnected) {
      try {
        previousFocus.focus({ preventScroll: true });
      } catch {
        /* ignore */
      }
    }
  }

  requestAnimationFrame(() => {
    requestAnimationFrame(() => overlay.classList.add('show'));
  });

  const handle = {
    overlay,
    modalEl,
    bodyEl,
    primaryBtn,
    close,
    setBusy,
    setError,
    setPrimaryEnabled,
    isClosed: () => closed,
  };
  return handle;
}

function focusSoon(el) {
  if (!el) return;
  requestAnimationFrame(() => {
    try {
      el.focus({ preventScroll: true });
      if (typeof el.select === 'function' && el.tagName === 'INPUT') el.select();
    } catch {
      /* ignore */
    }
  });
}

const FOOT_BASE = '';

/* ------------------------------------------------------------------ */
/* Confirm dialog                                                      */
/* ------------------------------------------------------------------ */

export function confirmDialog(root, {
  title,
  messageHtml,
  detailHtml = '',
  previewHtml = '',
  iconName = 'warning',
  danger = false,
  confirmLabel = '确定',
  busyLabel = '处理中…',
  cancelLabel = '取消',
  onSubmit,
}) {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const bodyHtml = `
      <div class="confirm-box">
        <div class="confirm-icon${danger ? ' danger' : ''}">${icon(iconName)}</div>
        <div class="confirm-text">
          <p>${messageHtml}</p>
          ${detailHtml ? `<p class="confirm-detail">${detailHtml}</p>` : ''}
          ${previewHtml ? `<div class="confirm-preview">${previewHtml}</div>` : ''}
        </div>
      </div>
      <div class="modal-error" role="alert"></div>`;
    const footHtml = `
      ${FOOT_BASE}
      <button class="btn btn-ghost" type="button" data-modal-cancel>${escapeHtml(cancelLabel)}</button>
      <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" type="button" data-modal-primary data-busy-label="${escapeHtml(busyLabel)}">${escapeHtml(confirmLabel)}</button>`;

    const modal = openModal(root, { title, size: 'sm', bodyHtml, footHtml });
    const primary = modal.primaryBtn;
    const cancel = modal.overlay.querySelector('[data-modal-cancel]');
    let finished = false;

    cancel.addEventListener('click', () => {
      modal.close();
      settle(null);
    });
    modal.overlay.addEventListener('mousedown', (event) => {
      if (event.target === modal.overlay && !modal.isClosed()) settle(null);
    });
    // Also treat the X / Esc close as cancel.
    const observer = new MutationObserver(() => {
      if (!modal.overlay.classList.contains('show') && !finished) {
        finished = true;
        settle(null);
        observer.disconnect();
      }
    });
    observer.observe(modal.overlay, { attributes: true, attributeFilter: ['class'] });

    async function submit() {
      if (modal.isClosed() && finished) return;
      modal.setError('');
      modal.setBusy(true);
      try {
        const result = await onSubmit();
        finished = true;
        modal.close();
        settle({ result });
        return result;
      } catch (err) {
        modal.setBusy(false);
        modal.setError(err?.message || '操作失败，请重试');
      }
    }

    primary.addEventListener('click', submit);
    focusSoon(cancel);
  });
}

/* ------------------------------------------------------------------ */
/* New tag dialog (sidebar)                                            */
/* ------------------------------------------------------------------ */

export function newTagDialog(root, { title = '新建标签', subtitle = '', onSubmit }) {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const bodyHtml = `
      <input class="text-input" type="text" data-tag-name maxlength="24" autocomplete="off" spellcheck="false" placeholder="标签名称，例如：旅行、家人、工作…" aria-label="标签名称" style="width:100%">
      <div class="color-palette" data-palette role="group" aria-label="标签颜色"></div>
      <div class="new-tag-preview" data-preview></div>
      <div class="modal-error" role="alert"></div>`;
    const footHtml = `
      <button class="btn btn-ghost" type="button" data-modal-cancel>取消</button>
      <button class="btn btn-primary" type="button" data-modal-primary data-busy-label="正在创建…">创建标签</button>`;
    const modal = openModal(root, { title, subtitle, size: 'sm', bodyHtml, footHtml });
    const input = modal.overlay.querySelector('[data-tag-name]');
    const palette = modal.overlay.querySelector('[data-palette]');
    const preview = modal.overlay.querySelector('[data-preview]');
    const cancel = modal.overlay.querySelector('[data-modal-cancel]');
    let color = TAG_COLORS[0];
    let finished = false;

    const observer = new MutationObserver(() => {
      if (!modal.overlay.classList.contains('show') && !finished) {
        finished = true;
        settle(null);
        observer.disconnect();
      }
    });
    observer.observe(modal.overlay, { attributes: true, attributeFilter: ['class'] });

    function renderPalette() {
      palette.innerHTML = TAG_COLORS.map((c) => `
        <button class="color-swatch${c === color ? ' active' : ''}" type="button" data-color="${c}" style="--sw:${c}" title="${c}" aria-label="选择颜色 ${c}" aria-pressed="${c === color}"></button>`).join('')
        + '<span class="color-hint">选择标签颜色</span>';
    }
    function renderPreview() {
      const name = input.value.trim();
      preview.innerHTML = name
        ? `<span class="new-tag-preview-label">预览</span><span class="preview-chip" style="--tc:${escapeHtml(color)}"><span class="dot"></span>${escapeHtml(name)}</span>`
        : '<span class="new-tag-preview-label">预览</span><span class="new-tag-empty">输入名称后显示标签效果</span>';
    }

    palette.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-color]');
      if (!btn) return;
      color = btn.dataset.color;
      renderPalette();
      renderPreview();
    });
    input.addEventListener('input', () => {
      modal.setError('');
      renderPreview();
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        submit();
      }
    });
    cancel.addEventListener('click', () => {
      modal.close();
      settle(null);
    });

    async function submit() {
      if (modal.isClosed() && finished) return;
      const name = input.value.replace(/\s+/g, ' ').trim();
      if (!name) {
        modal.setError('请输入标签名称');
        input.focus();
        return;
      }
      if (name.length > 24) {
        modal.setError('标签名称不能超过 24 个字');
        input.focus();
        return;
      }
      modal.setError('');
      modal.setBusy(true);
      try {
        await onSubmit({ name, color });
        finished = true;
        modal.close();
        settle({ name, color });
      } catch (err) {
        modal.setBusy(false);
        modal.setError(err?.message || '创建标签失败');
        input.focus();
      }
    }

    modal.primaryBtn.addEventListener('click', submit);
    renderPalette();
    renderPreview();
    focusSoon(input);
  });
}

/* ------------------------------------------------------------------ */
/* Batch tag dialog                                                    */
/* ------------------------------------------------------------------ */

export function tagModal(root, { images, tags, usage = new Map(), onSubmit }) {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const bodyHtml = `
      <div class="tag-tabs" role="tablist" aria-label="标签操作">
        <button class="tag-tab active" type="button" role="tab" aria-selected="true" data-tab="add">添加标签</button>
        <button class="tag-tab" type="button" role="tab" aria-selected="false" data-tab="remove">移除标签</button>
      </div>
      <div class="tag-options" data-options role="group" aria-label="选择标签"></div>
      <div class="tag-new" data-new-wrap>
        <div class="tag-new-label">${icon('sparkles')}新建标签并添加</div>
        <div class="tag-new-row">
          <input class="text-input" type="text" data-new-tag maxlength="24" autocomplete="off" spellcheck="false" placeholder="新标签名称，例如：待整理" aria-label="新标签名称">
        </div>
        <div class="color-palette" data-palette role="group" aria-label="新标签颜色"></div>
      </div>
      <div class="modal-error" role="alert"></div>`;
    const footHtml = `
      <span class="foot-note">已选 ${images.length} 张图片</span>
      <button class="btn btn-ghost" type="button" data-modal-cancel>取消</button>
      <button class="btn btn-primary" type="button" data-modal-primary data-busy-label="正在更新…">应用标签</button>`;
    const modal = openModal(root, {
      title: '编辑标签',
      subtitle: `为选中的 ${images.length} 张图片批量添加或移除标签。`,
      bodyHtml,
      footHtml,
    });
    const tabsEl = modal.overlay.querySelector('.tag-tabs');
    const optionsEl = modal.overlay.querySelector('[data-options]');
    const newWrap = modal.overlay.querySelector('[data-new-wrap]');
    const newInput = modal.overlay.querySelector('[data-new-tag]');
    const paletteEl = modal.overlay.querySelector('[data-palette]');
    const cancel = modal.overlay.querySelector('[data-modal-cancel]');

    const addSet = new Set();
    const removeSet = new Set();
    let activeTab = 'add';
    let newColor = TAG_COLORS[0];
    let finished = false;

    const observer = new MutationObserver(() => {
      if (!modal.overlay.classList.contains('show') && !finished) {
        finished = true;
        settle(null);
        observer.disconnect();
      }
    });
    observer.observe(modal.overlay, { attributes: true, attributeFilter: ['class'] });

    function renderTabs() {
      for (const tab of tabsEl.querySelectorAll('[data-tab]')) {
        const isActive = tab.dataset.tab === activeTab;
        tab.classList.toggle('active', isActive);
        tab.setAttribute('aria-selected', String(isActive));
      }
      newWrap.hidden = activeTab !== 'add';
    }

    function optionHtml(tag, checked, countText) {
      return `
        <button class="tag-option${checked ? ' checked' : ''}" type="button" role="checkbox" aria-checked="${checked}" data-tag-id="${tag.id}" style="--tc:${escapeHtml(tag.color || '#E85D3F')}">
          <span class="opt-check">${icon('check')}</span>
          <span class="opt-name">${escapeHtml(tag.name)}</span>
          <span class="opt-count">${escapeHtml(countText)}</span>
        </button>`;
    }

    function renderOptions() {
      if (activeTab === 'add') {
        if (!tags.length) {
          optionsEl.innerHTML = '<div class="tag-options-empty">还没有标签。<br>在下方输入名称，创建第一个标签。</div>';
          return;
        }
        optionsEl.innerHTML = tags
          .map((tag) => optionHtml(tag, addSet.has(tag.id), `${tag.count ?? 0} 张`))
          .join('');
      } else {
        const used = tags.filter((tag) => (usage.get(tag.id) ?? 0) > 0);
        if (!used.length) {
          optionsEl.innerHTML = '<div class="tag-options-empty">所选图片还没有任何标签，<br>没有可以移除的标签。</div>';
          return;
        }
        optionsEl.innerHTML = used
          .map((tag) => optionHtml(tag, removeSet.has(tag.id), `${usage.get(tag.id)} 张`))
          .join('');
      }
    }

    function renderPalette() {
      paletteEl.innerHTML = TAG_COLORS.map((c) => `
        <button class="color-swatch${c === newColor ? ' active' : ''}" type="button" data-color="${c}" style="--sw:${c}" title="${c}" aria-label="选择颜色 ${c}" aria-pressed="${c === newColor}"></button>`).join('');
    }

    tabsEl.addEventListener('click', (event) => {
      const tab = event.target.closest('[data-tab]');
      if (!tab || tab.dataset.tab === activeTab) return;
      activeTab = tab.dataset.tab;
      modal.setError('');
      renderTabs();
      renderOptions();
    });

    optionsEl.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-tag-id]');
      if (!btn) return;
      const id = Number(btn.dataset.tagId);
      modal.setError('');
      if (activeTab === 'add') {
        if (addSet.has(id)) addSet.delete(id);
        else {
          addSet.add(id);
          removeSet.delete(id);
        }
      } else if (removeSet.has(id)) {
        removeSet.delete(id);
      } else {
        removeSet.add(id);
        addSet.delete(id);
      }
      renderOptions();
    });

    paletteEl.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-color]');
      if (!btn) return;
      newColor = btn.dataset.color;
      renderPalette();
    });
    newInput.addEventListener('input', () => modal.setError(''));

    cancel.addEventListener('click', () => {
      modal.close();
      settle(null);
    });

    async function submit() {
      if (modal.isClosed() && finished) return;
      const newTagName = newInput.value.replace(/\s+/g, ' ').trim();
      if (newTagName.length > 24) {
        modal.setError('标签名称不能超过 24 个字');
        newInput.focus();
        return;
      }
      if (addSet.size === 0 && removeSet.size === 0 && !newTagName) {
        modal.setError('请选择要添加或移除的标签，或输入一个新标签名称');
        return;
      }
      const payload = {
        ids: images.map((img) => img.id),
        addTagIds: [...addSet],
        removeTagIds: [...removeSet],
        newTagName: newTagName || null,
        newTagColor: newTagName ? newColor : null,
      };
      modal.setError('');
      modal.setBusy(true);
      try {
        const result = await onSubmit(payload);
        finished = true;
        modal.close();
        settle({ payload, result });
      } catch (err) {
        modal.setBusy(false);
        modal.setError(err?.message || '更新标签失败');
      }
    }

    modal.primaryBtn.addEventListener('click', submit);
    newInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        submit();
      }
    });
    renderTabs();
    renderOptions();
    renderPalette();
    focusSoon(modal.primaryBtn);
  });
}

/* ------------------------------------------------------------------ */
/* Folder browser dialog (add / copy / move)                           */
/* ------------------------------------------------------------------ */

const FOLDER_MODE_TEXT = {
  add: {
    title: '添加照片文件夹',
    subtitle: '浏览并选择存放照片的文件夹，其中的子文件夹也会被一起扫描。',
    confirm: '添加此文件夹',
    busy: '正在添加…',
  },
  copy: {
    title: '复制图片',
    subtitle: '选择目标文件夹，选中的图片会被复制到那里。遇到同名文件会自动改名，不会覆盖原文件。',
    confirm: '复制到此处',
    busy: '正在复制…',
  },
  move: {
    title: '移动图片',
    subtitle: '选择目标文件夹，选中的图片会被移动到那里。遇到同名文件会自动改名，不会覆盖原文件。',
    confirm: '移动到此处',
    busy: '正在移动…',
  },
};

function samePathKey(a, b) {
  return String(a || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
    === String(b || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

export function folderDialog(root, { mode = 'add', initialPath = '', count = 0, onSubmit }) {
  const text = FOLDER_MODE_TEXT[mode] || FOLDER_MODE_TEXT.add;
  return new Promise((resolve) => {
    let settled = false;
    const settle = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const bodyHtml = `
      <div class="fb-toolbar">
        <button class="fb-up" type="button" data-fb="up" title="上一级文件夹" aria-label="上一级文件夹" disabled>${icon('arrow-up')}</button>
        <form class="fb-path-form" data-fb-form autocomplete="off">
          <input class="fb-input" type="text" data-fb-input value="${escapeHtml(initialPath || '')}" placeholder="输入或粘贴文件夹路径，按回车前往" spellcheck="false" autocomplete="off" aria-label="文件夹路径">
          <button class="fb-go" type="submit">前往</button>
        </form>
      </div>
      <div class="fb-main">
        <div class="fb-quick" data-fb-quick></div>
        <div class="fb-list-wrap" data-fb-list></div>
      </div>
      <div class="fb-note" data-fb-note hidden></div>
      <div class="modal-error" role="alert"></div>`;
    const footHtml = `
      <span class="foot-note" data-fb-foot></span>
      <button class="btn btn-ghost" type="button" data-modal-cancel>取消</button>
      <button class="btn btn-primary" type="button" data-modal-primary data-busy-label="${escapeHtml(text.busy)}" disabled>${escapeHtml(text.confirm)}</button>`;
    const modal = openModal(root, {
      title: text.title,
      subtitle: mode === 'add' ? text.subtitle : `${text.subtitle.replace('选中的图片', `选中的 ${count} 张图片`)}`,
      size: 'lg',
      bodyHtml,
      footHtml,
    });
    const overlay = modal.overlay;
    const upBtn = overlay.querySelector('[data-fb="up"]');
    const formEl = overlay.querySelector('[data-fb-form]');
    const inputEl = overlay.querySelector('[data-fb-input]');
    const quickEl = overlay.querySelector('[data-fb-quick]');
    const listEl = overlay.querySelector('[data-fb-list]');
    const noteEl = overlay.querySelector('[data-fb-note]');
    const footNoteEl = overlay.querySelector('[data-fb-foot]');
    const cancel = overlay.querySelector('[data-modal-cancel]');

    let listing = null;
    let listingError = '';
    let canConfirm = false;
    let requestSeq = 0;
    let triedFallback = false;
    let finished = false;
    let initialRequest = true;

    const observer = new MutationObserver(() => {
      if (!overlay.classList.contains('show') && !finished) {
        finished = true;
        settle(null);
        observer.disconnect();
      }
    });
    observer.observe(overlay, { attributes: true, attributeFilter: ['class'] });

    function renderQuick() {
      if (!listing || !Array.isArray(listing.quick)) {
        quickEl.innerHTML = '';
        return;
      }
      const normal = listing.quick.filter((item) => !String(item.id || '').startsWith('drive-'));
      const drives = listing.quick.filter((item) => String(item.id || '').startsWith('drive-'));
      const renderGroup = (title, items) => {
        if (!items.length) return '';
        return `<div class="fb-quick-title">${escapeHtml(title)}</div>` + items.map((item) => {
          const active = samePathKey(item.path, listing.path);
          return `<button class="fb-quick-item${active ? ' active' : ''}" type="button" data-fb-path="${escapeHtml(item.path)}" title="${escapeHtml(item.path)}">${icon(item.icon || 'folder')}<span>${escapeHtml(item.label)}</span></button>`;
        }).join('');
      };
      quickEl.innerHTML = renderGroup('快速位置', normal) + renderGroup('磁盘', drives);
    }

    function renderList() {
      if (listingError) {
        listEl.innerHTML = `<div class="fb-state">${icon('warning')}<span>${escapeHtml(listingError)}<br>可以修改上方路径后重新前往，或从左侧选择其他位置。</span></div>`;
        return;
      }
      if (!listing) {
        listEl.innerHTML = `<div class="fb-state">${icon('folder')}<span>选择一个位置开始浏览</span></div>`;
        return;
      }
      const dirs = listing.dirs || [];
      const head = `<div class="fb-list-head"><span>${dirs.length ? `${dirs.length} 个子文件夹` : '子文件夹'}</span></div>`;
      if (!dirs.length) {
        listEl.innerHTML = `${head}<div class="fb-state">${icon('folder')}<span>这个文件夹里没有子文件夹<br>可以直接选择当前文件夹</span></div>`;
        return;
      }
      const rows = dirs.map((dir) => `
        <button class="fb-dir" type="button" data-fb-path="${escapeHtml(dir.path)}" title="${escapeHtml(dir.path)}">
          <span class="fb-dir-icon">${icon('folder')}</span>
          <span class="fb-dir-name">${escapeHtml(dir.name)}</span>
          <span class="fb-dir-chevron">${icon('chevron-right')}</span>
        </button>`).join('');
      const truncated = listing.truncated ? '<div class="fb-truncated">文件夹数量较多，仅显示前 1500 个，可直接在上方输入完整路径前往。</div>' : '';
      listEl.innerHTML = `${head}${rows}${truncated}`;
    }

    function renderNote() {
      if (!listing || listingError) {
        noteEl.hidden = true;
        noteEl.innerHTML = '';
        footNoteEl.textContent = '';
        canConfirm = false;
        modal.setPrimaryEnabled(false);
        return;
      }
      let cls = '';
      let iconName = 'info';
      let html = '';
      if (mode === 'add') {
        if (listing.inLibrary || listing.containsLibrary) {
          cls = 'warn';
          iconName = 'warning';
          if (listing.libraryRoot) {
            html = `「${escapeHtml(listing.libraryRoot.name)}」已经在图库中，无需重复添加。可以进入它的子文件夹，或选择其他位置。`;
          } else if (listing.inLibrary) {
            html = '当前文件夹位于图库中已添加的文件夹内，其中的图片已经被索引，无需重复添加。可以选择其他位置。';
          } else {
            html = '当前文件夹包含图库中已添加的文件夹，不能再作为新的图库文件夹。可以进入它的子文件夹，或选择其他位置。';
          }
          canConfirm = false;
        } else {
          cls = 'ok';
          iconName = 'check-circle';
          html = '将添加当前文件夹（包括其中所有子文件夹的图片）。添加后会自动扫描并在后台识别图片文字。';
          canConfirm = true;
        }
        footNoteEl.textContent = `将添加：${listing.path}`;
      } else if (mode === 'copy') {
        if (listing.inLibrary) {
          cls = 'ok';
          iconName = 'check-circle';
          html = '目标位于图库中，复制完成后新文件会立即纳入图库索引。';
        } else {
          iconName = 'info';
          html = '目标不在图库文件夹内，复制出的文件只是普通副本，不会被 Photo Flow 索引。';
        }
        canConfirm = true;
        footNoteEl.textContent = `复制到：${listing.path}`;
      } else {
        if (listing.inLibrary) {
          cls = 'ok';
          iconName = 'check-circle';
          html = '目标位于图库中，移动完成后照片会更新到新位置并继续保留在索引中。';
        } else {
          iconName = 'warning';
          cls = 'warn';
          html = '目标不在图库文件夹内，移动后这些照片会从 Photo Flow 图库索引中移除（文件本身仍保留在目标文件夹）。';
        }
        canConfirm = true;
        footNoteEl.textContent = `移动到：${listing.path}`;
      }
      noteEl.className = `fb-note${cls ? ` ${cls}` : ''}`;
      noteEl.innerHTML = `${icon(iconName)}<span>${html}</span>`;
      noteEl.hidden = false;
      modal.setPrimaryEnabled(canConfirm);
    }

    function renderLoadingState() {
      listEl.innerHTML = '<div class="fb-state"><span class="mini-spinner"></span><span>正在读取文件夹…</span></div>';
    }

    async function go(rawPath, { isFallback = false } = {}) {
      if (modal.isClosed()) return;
      requestSeq += 1;
      const seq = requestSeq;
      listingError = '';
      modal.setError('');
      canConfirm = false;
      modal.setPrimaryEnabled(false);
      upBtn.disabled = true;
      renderLoadingState();
      try {
        const data = await api.fsList(rawPath);
        if (seq !== requestSeq || modal.isClosed()) return;
        listing = data;
        initialRequest = false;
        inputEl.value = data.path;
        renderQuick();
        renderList();
        renderNote();
        upBtn.disabled = !data.parent;
        if (isFallback && rawPath) {
          // Remember silent fallback so we don't loop.
          triedFallback = true;
        }
      } catch (err) {
        if (seq !== requestSeq || modal.isClosed()) return;
        if (initialRequest && !isFallback && !triedFallback) {
          // The saved/initial path may no longer exist: fall back to home once.
          triedFallback = true;
          initialRequest = false;
          go('', { isFallback: true });
          return;
        }
        listingError = err?.message || '无法读取该文件夹';
        renderList();
        renderNote();
        upBtn.disabled = !listing?.parent;
        if (!listing) {
          renderQuick();
        }
        inputEl.focus();
        try {
          inputEl.select();
        } catch {
          /* ignore */
        }
      }
    }

    upBtn.addEventListener('click', () => {
      if (listing?.parent) go(listing.parent);
    });
    formEl.addEventListener('submit', (event) => {
      event.preventDefault();
      const value = inputEl.value.trim();
      go(value);
    });
    overlay.addEventListener('click', (event) => {
      const target = event.target.closest('[data-fb-path]');
      if (!target || !overlay.contains(target)) return;
      go(target.dataset.fbPath);
    });
    cancel.addEventListener('click', () => {
      modal.close();
      settle(null);
    });

    modal.primaryBtn.addEventListener('click', async () => {
      if (!canConfirm || !listing) return;
      modal.setError('');
      modal.setBusy(true);
      try {
        const result = await onSubmit(listing.path);
        finished = true;
        modal.close();
        settle({ path: listing.path, result });
      } catch (err) {
        modal.setBusy(false);
        modal.setPrimaryEnabled(canConfirm);
        modal.setError(err?.message || '操作失败，请重试');
      }
    });

    go(initialPath || '');
  });
}
