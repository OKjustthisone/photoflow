export const TAG_COLORS = ['#E85D3F', '#D99A2B', '#3E8E7E', '#4C7FB8', '#8B6BB8', '#C85C8E', '#5C8A3C', '#6B7280'];

export function icon(name, cls = '') {
  return `<svg class="icon${cls ? ` ${cls}` : ''}" aria-hidden="true"><use href="/assets/icons.svg#i-${name}"></use></svg>`;
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Escape text and wrap every query token match in <mark>. */
export function highlightText(text, tokens) {
  const source = String(text ?? '');
  const list = [...new Set((tokens ?? []).filter(Boolean))].sort((a, b) => b.length - a.length);
  if (list.length === 0) return escapeHtml(source);
  const re = new RegExp(`(${list.map(escapeRegExp).join('|')})`, 'gi');
  const parts = source.split(re);
  return parts
    .map((part, index) => (index % 2 === 1 ? `<mark>${escapeHtml(part)}</mark>` : escapeHtml(part)))
    .join('');
}

export function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return '—';
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(value < 10240 ? 1 : 0)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(value < 10 * 1024 * 1024 ? 2 : 1)} MB`;
  return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/** Parse "YYYY-MM-DDTHH:mm:ss" as local time (no timezone shift). */
export function parseLocalDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(String(value ?? ''));
  if (!match) return new Date(NaN);
  const [, y, mo, d, h = '0', mi = '0', s = '0'] = match;
  return new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
}

export function formatDateLong(value) {
  const d = parseLocalDate(value);
  if (Number.isNaN(d.getTime())) return '未知时间';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatDateTimeShort(value) {
  const d = parseLocalDate(value);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function weekdayName(date) {
  return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][date.getDay()] ?? '';
}

export function formatExposure(seconds) {
  const v = Number(seconds);
  if (!Number.isFinite(v) || v <= 0) return null;
  if (v >= 1) return `${Number(v.toFixed(1))}s`;
  const denom = Math.round(1 / v);
  return `1/${denom}s`;
}

export function showToast(root, message, type = 'success', detail = '') {
  if (!root) return;
  const iconName = type === 'error' ? 'warning' : type === 'info' ? 'info' : 'check-circle';
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `
    <span class="toast-icon">${icon(iconName)}</span>
    <div class="toast-body">
      <div class="toast-title">${escapeHtml(message)}</div>
      ${detail ? `<div class="toast-detail">${escapeHtml(detail)}</div>` : ''}
    </div>`;
  root.appendChild(el);
  while (root.children.length > 4) root.firstElementChild?.remove();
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

export function isMacPlatform() {
  return /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
}

export function debounce(fn, wait = 250) {
  let timer = null;
  const wrapped = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, wait);
  };
  wrapped.cancel = () => {
    clearTimeout(timer);
    timer = null;
  };
  wrapped.flush = (...args) => {
    clearTimeout(timer);
    timer = null;
    fn(...args);
  };
  return wrapped;
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
