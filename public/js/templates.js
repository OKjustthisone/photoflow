import {
  icon,
  escapeHtml,
  highlightText,
  weekdayName,
  parseLocalDate,
} from './ui.js';

/* ------------------------------------------------------------------ */
/* Empty / welcome states                                              */
/* ------------------------------------------------------------------ */

export function welcomeHtml() {
  return `
  <div class="welcome">
    <div class="welcome-art" aria-hidden="true">
      <div class="polaroid p1"><div class="polaroid-img"></div></div>
      <div class="polaroid p3"><div class="polaroid-img"></div></div>
      <div class="polaroid p2">
        <div class="polaroid-img">
          <svg viewBox="0 0 150 150" preserveAspectRatio="xMidYMid slice">
            <circle cx="104" cy="36" r="15" fill="#fff4d6" opacity=".95"/>
            <path d="M0 112 L42 66 L72 96 L98 72 L150 118 L150 150 L0 150 Z" fill="#b4674b" opacity=".78"/>
            <path d="M0 128 L34 102 L64 122 L96 98 L150 132 L150 150 L0 150 Z" fill="#7f4034" opacity=".82"/>
          </svg>
        </div>
        <span class="polaroid-cap">a moment in flow</span>
      </div>
      <span class="float-chip chip-tag"><span class="dot"></span>旅行</span>
      <span class="float-chip chip-ocr">${icon('scan-text')}图内文字可搜索</span>
    </div>
    <span class="eyebrow">${icon('sparkles')}本地智能相册</span>
    <h2>把散落的照片，整理成<br>一条 <em>Photo Flow</em></h2>
    <p>添加电脑里的照片文件夹，Photo Flow 会在本机自动索引、生成缩略图，并识别图片里的中英文文字。之后按文件夹、标签筛选，或直接搜索图片中的文字，都能立刻找到那张照片。</p>
    <div class="welcome-actions">
      <button class="btn btn-primary btn-lg" type="button" data-empty-action="add">${icon('folder-plus')}添加照片文件夹</button>
      <button class="btn btn-ghost btn-lg" type="button" data-empty-action="focus-search">${icon('search')}搜索图片文字</button>
    </div>
    <div class="welcome-note">${icon('info')}所有索引与文字识别都在本机完成，照片不会上传到云端</div>
    <div class="feature-row">
      <div class="feature-card">
        <div class="feature-icon">${icon('layers')}</div>
        <h3>文件夹与标签</h3>
        <p>按文件夹树浏览照片，用彩色标签自由归类；支持多选后批量加标签、复制、移动与删除。</p>
      </div>
      <div class="feature-card">
        <div class="feature-icon">${icon('scan-text')}</div>
        <h3>图内文字搜索</h3>
        <p>自动识别截图、发票、海报里的中英文文字，和文件名、标签一起搜索，多个关键词同时匹配。</p>
      </div>
      <div class="feature-card">
        <div class="feature-icon">${icon('camera')}</div>
        <h3>时间线与 EXIF</h3>
        <p>读取拍摄时间与相机参数，在右侧时间线中按年月快速跳转；每张照片都能在新窗口中放大细看。</p>
      </div>
    </div>
  </div>`;
}

export function loadingHtml() {
  return `
  <div class="empty">
    <div class="spinner-lg" aria-hidden="true"></div>
    <h2>正在加载图库…</h2>
    <p>马上就好。</p>
  </div>`;
}

export function emptyHtml({ iconName = 'image', title, message, actions = [] }) {
  const buttons = actions
    .map((a) => {
      const cls = a.primary ? 'btn btn-primary' : 'btn btn-ghost';
      return `<button class="${cls}" type="button" data-empty-action="${escapeHtml(a.action)}">${a.icon ? icon(a.icon) : ''}${escapeHtml(a.label)}</button>`;
    })
    .join('');
  return `
  <div class="empty">
    <div class="empty-icon">${icon(iconName)}</div>
    <h2>${escapeHtml(title)}</h2>
    <p>${message}</p>
    ${buttons ? `<div class="empty-actions">${buttons}</div>` : ''}
  </div>`;
}

/* ------------------------------------------------------------------ */
/* Sidebar                                                             */
/* ------------------------------------------------------------------ */

export function folderTreeHtml(folders, filter, scanning, collapsed) {
  if (!folders.length) {
    return `<div class="tree-empty">还没有添加文件夹。<br>点击右上角的「+」添加照片文件夹。</div>`;
  }
  return folders.map((folder) => folderNodeHtml(folder.id, folder, filter, scanning, collapsed, true)).join('');
}

function folderNodeHtml(folderId, node, filter, scanning, collapsed, isRoot) {
  const key = isRoot ? `f:${folderId}` : `d:${folderId}:${node.dir}`;
  const dir = node.dir || '';
  const hasChildren = node.children && node.children.length > 0;
  const isCollapsed = collapsed.has(key);
  const active = filter.folderId === folderId
    && (filter.dir || '') === dir
    && filter.tagId == null
    && !filter.untagged;

  let toggleHtml;
  if (hasChildren) {
    toggleHtml = `<button class="tree-toggle${isCollapsed ? ' collapsed' : ''}" type="button" data-tree-toggle="${escapeHtml(key)}" aria-label="${isCollapsed ? '展开' : '折叠'}" aria-expanded="${!isCollapsed}">${icon('chevron-down')}</button>`;
  } else {
    toggleHtml = '<span class="tree-toggle-spacer"></span>';
  }

  let trailing = '';
  if (isRoot) {
    const scan = scanning.get(folderId);
    const scanError = !scan && node.scan_error ? String(node.scan_error) : '';
    if (scan) {
      const progress = scan.total ? ` ${scan.processed || 0}/${scan.total}` : '';
      trailing = `<span class="tree-scan" title="正在扫描${progress}">${icon('loader')}</span>`;
    } else if (scanError) {
      trailing = `<span class="tree-warn" title="扫描出错：${escapeHtml(scanError)}">${icon('warning')}</span>`;
    } else {
      trailing = `<span class="tree-count">${node.count ?? 0}</span>`;
    }
    if (!scan) {
      trailing += `<button class="tree-remove" type="button" data-remove-folder="${folderId}" title="从图库移除文件夹" aria-label="移除文件夹 ${escapeHtml(node.name)}">${icon('x')}</button>`;
    }
  } else {
    trailing = `<span class="tree-count">${node.count ?? 0}</span>`;
  }

  const childrenHtml = hasChildren && !isCollapsed
    ? `<div class="tree-children">${node.children.map((child) => folderNodeHtml(folderId, child, filter, scanning, collapsed, false)).join('')}</div>`
    : '';

  return `
  <div class="tree-node">
    <div class="tree-row">
      ${toggleHtml}
      <button class="tree-main${active ? ' active' : ''}" type="button" data-folder-id="${folderId}" data-dir="${escapeHtml(dir)}" title="${escapeHtml(node.name)}${dir ? ` · ${escapeHtml(dir)}` : ''}">
        <span class="tree-icon">${icon('folder')}</span>
        <span class="tree-name">${escapeHtml(node.name)}</span>
        ${trailing}
      </button>
    </div>
    ${childrenHtml}
  </div>`;
}

export function sidebarTagsHtml(tags, untaggedCount, filter) {
  const untaggedActive = filter.untagged && filter.tagId == null;
  const rows = [];
  rows.push(`
    <div class="tag-row">
      <button class="tag-main${untaggedActive ? ' active' : ''}" type="button" data-tag-filter="untagged">
        <span class="tag-dot untagged"></span>
        <span class="tag-name">未标记</span>
        <span class="tag-count">${untaggedCount ?? 0}</span>
      </button>
    </div>`);
  for (const tag of tags) {
    const active = !filter.untagged && filter.tagId === tag.id;
    const color = escapeHtml(tag.color || '#E85D3F');
    rows.push(`
      <div class="tag-row">
        <button class="tag-main${active ? ' active' : ''}" type="button" data-tag-filter="${tag.id}" style="--tc:${color}" title="标签：${escapeHtml(tag.name)} · ${tag.count} 张图片">
          <span class="tag-dot" style="--tc:${color}"></span>
          <span class="tag-name">${escapeHtml(tag.name)}</span>
          <span class="tag-count">${tag.count ?? 0}</span>
        </button>
        <button class="tag-delete" type="button" data-delete-tag="${tag.id}" title="删除标签" aria-label="删除标签 ${escapeHtml(tag.name)}">${icon('x')}</button>
      </div>`);
  }
  if (!tags.length) {
    rows.push('<div class="tag-hint">还没有标签。勾选图片后点击下方「标签」按钮，即可为多张图片批量添加。</div>');
  }
  return rows.join('');
}

/* ------------------------------------------------------------------ */
/* Header / breadcrumb / filter bar                                    */
/* ------------------------------------------------------------------ */

export function breadcrumbHtml(filter, folder, tag) {
  const sep = `<span class="crumb-sep">${icon('chevron-right')}</span>`;
  const parts = [];
  if (filter.hidden) {
    parts.push(`<button type="button" data-crumb="all">全部图片</button>`, sep, '<span class="crumb-current">已隐藏</span>');
  } else if (filter.folderId != null && folder) {
    parts.push(`<button type="button" data-crumb="all">全部图片</button>`);
    const dirParts = filter.dir ? String(filter.dir).split('/').filter(Boolean) : [];
    if (dirParts.length === 0) {
      parts.push(sep, `<span class="crumb-current">${escapeHtml(folder.name)}</span>`);
    } else {
      parts.push(sep, `<button type="button" data-crumb-folder="${folder.id}" data-dir="">${escapeHtml(folder.name)}</button>`);
      let acc = '';
      dirParts.forEach((part, index) => {
        acc = acc ? `${acc}/${part}` : part;
        parts.push(sep);
        if (index === dirParts.length - 1) {
          parts.push(`<span class="crumb-current">${escapeHtml(part)}</span>`);
        } else {
          parts.push(`<button type="button" data-crumb-folder="${folder.id}" data-dir="${escapeHtml(acc)}">${escapeHtml(part)}</button>`);
        }
      });
    }
  } else if (filter.untagged) {
    parts.push(`<button type="button" data-crumb="all">全部图片</button>`, sep, '<span>标签</span>', sep, '<span class="crumb-current">未标记</span>');
  } else if (filter.tagId != null && tag) {
    parts.push(`<button type="button" data-crumb="all">全部图片</button>`, sep, '<span>标签</span>', sep, `<span class="crumb-current">${escapeHtml(tag.name)}</span>`);
  } else {
    parts.push('<span class="crumb-current">全部图片</span>');
  }
  return parts.join('');
}

export function viewMeta({ filter, folder, tag, loaded, loading, total, ocr }) {
  let title = '全部图片';
  let subtitleParts = [];

  if (filter.hidden) {
    title = '已隐藏的图片';
    subtitleParts.push('从图库中隐藏的照片，不会出现在「全部图片」和搜索中');
  } else if (filter.folderId != null && folder) {
    const dirParts = filter.dir ? String(filter.dir).split('/').filter(Boolean) : [];
    title = dirParts.length ? dirParts[dirParts.length - 1] : folder.name;
    const full = dirParts.length ? `${folder.path}\\${dirParts.join('\\')}` : folder.path;
    subtitleParts.push(`文件夹：${full}`);
  } else if (filter.untagged) {
    title = '未标记的图片';
    subtitleParts.push('还没有添加任何标签的图片');
  } else if (filter.tagId != null && tag) {
    title = `标签 · ${tag.name}`;
    subtitleParts.push(`带有「${tag.name}」标签的图片`);
  } else {
    subtitleParts.push('本机图库中的全部照片');
  }

  if (loading && !loaded) {
    subtitleParts.push('正在加载…');
  } else {
    subtitleParts.unshift(filter.q ? `找到 ${total} 张匹配图片` : `共 ${total} 张图片`);
    if (filter.q) subtitleParts.push(`搜索「${filter.q}」`);
    if (ocr && filter.q && (ocr.pending || 0) + (ocr.processing || 0) > 0) {
      subtitleParts.push('文字识别仍在后台进行，新识别出的结果会自动加入搜索');
    }
  }

  return { title, subtitle: subtitleParts.join(' · ') };
}

export function filterBarHtml({ filter, folder, tag, total, loaded, ocr }) {
  const chips = [];
  if (filter.hidden) {
    chips.push({ key: 'hidden', iconName: 'eye-off', label: '已隐藏' });
  } else {
    if (filter.folderId != null && folder) {
      const dirLabel = filter.dir ? ` / ${String(filter.dir).split('/').join(' / ')}` : '';
      chips.push({ key: 'folder', iconName: 'folder', label: `${folder.name}${dirLabel}` });
    }
    if (filter.untagged) {
      chips.push({ key: 'tag', iconName: 'tag', label: '未标记' });
    } else if (filter.tagId != null && tag) {
      chips.push({ key: 'tag', iconName: 'tag', label: `标签：${tag.name}` });
    }
  }
  if (filter.q) {
    chips.push({ key: 'q', iconName: 'search', label: `搜索：${filter.q}` });
  }
  if (chips.length === 0) return '';

  const ocrRemaining = ocr ? (ocr.pending || 0) + (ocr.processing || 0) : 0;
  let summary = '';
  if (filter.q) {
    summary = `<span>搜索</span><q>${escapeHtml(filter.q)}</q><span>${loaded ? `找到 <strong>${total}</strong> 张图片` : '正在搜索…'}</span>`;
    if (ocrRemaining > 0) {
      summary += `<span class="searching-note" title="后台仍在识别剩余图片中的文字"><span class="mini-spinner"></span>文字识别进行中，结果可能继续增加</span>`;
    }
  } else {
    summary = `<span>${loaded ? `当前筛选共 <strong>${total}</strong> 张图片` : '正在筛选…'}</span>`;
  }

  const chipsHtml = chips.map((chip) => `
    <span class="filter-chip">
      <span>${icon(chip.iconName)} ${escapeHtml(chip.label)}</span>
      <button class="chip-x" type="button" data-clear-filter="${chip.key}" title="移除此筛选" aria-label="移除筛选 ${escapeHtml(chip.label)}">${icon('x')}</button>
    </span>`).join('');

  return `
    <div class="filter-summary">${icon(filter.q ? 'scan-text' : 'layers')}${summary}</div>
    <div class="filter-chips">${chipsHtml}<button class="chip-clear-all" type="button" data-clear-filter="all">清除全部</button></div>`;
}

/* ------------------------------------------------------------------ */
/* Gallery                                                             */
/* ------------------------------------------------------------------ */

function viewerHref(id, viewerContext) {
  const params = new URLSearchParams();
  params.set('id', String(id));
  if (viewerContext) {
    for (const [key, value] of Object.entries(viewerContext)) {
      if (value === null || value === undefined || value === '' || value === false) continue;
      params.set(key, String(value));
    }
  }
  return `/viewer?${params.toString()}`;
}

export function cardMetaHtml(img) {
  const tags = Array.isArray(img.tags) ? img.tags : [];
  const shownTags = tags.slice(0, 2);
  const restTags = tags.length - shownTags.length;
  const tagChips = shownTags
    .map((tag) => `<span class="tag-chip" style="--tc:${escapeHtml(tag.color || '#E85D3F')}">${escapeHtml(tag.name)}</span>`)
    .join('');
  const moreChips = restTags > 0 ? `<span class="tag-chip more" title="${escapeHtml(tags.slice(2).map((t) => t.name).join('、'))}">+${restTags}</span>` : '';
  const dims = img.width && img.height ? `<span class="card-dims">${img.width}×${img.height}</span>` : '';
  return (tagChips + moreChips + dims) || '<span class="card-dims">—</span>';
}

function cardHtml(img, ctx) {
  const selected = ctx.selected.has(img.id);
  const tokens = ctx.tokens ?? [];
  const snippet = img.snippet
    ? `<p class="card-snippet" title="识别出的图内文字">${highlightText(img.snippet, tokens)}</p>`
    : '';
  const href = viewerHref(img.id, ctx.viewerContext);

  return `
  <article class="card${selected ? ' selected' : ''}" data-id="${img.id}">
    <div class="card-media">
      <img src="${escapeHtml(img.urls.thumb)}" alt="${escapeHtml(img.filename)}" loading="${ctx.eagerCount > 0 ? 'eager' : 'lazy'}" decoding="async" draggable="false">
      <div class="card-tag-corner">
        <button class="card-tag-btn" type="button" data-card-tag="${img.id}" aria-haspopup="dialog" aria-expanded="false" aria-label="编辑「${escapeHtml(img.filename)}」的标签" title="标签">
          ${icon('tag')}<span>标签</span>
        </button>
      </div>
    </div>
    <div class="card-info">
      <a class="card-link" href="${escapeHtml(href)}" target="_blank" rel="noopener" draggable="false">
        <div class="card-title">${highlightText(img.filename, tokens)}</div>
        <div class="card-meta">${cardMetaHtml(img)}</div>
        ${snippet}
      </a>
    </div>
    <button class="card-check" type="button" role="checkbox" aria-checked="${selected}" aria-label="${selected ? '取消选择' : '选择'} ${escapeHtml(img.filename)}" data-check="${img.id}">${icon('check')}</button>
  </article>`;
}

export function galleryHtml(images, { selected, tokens, viewerContext }) {
  // Group consecutive images by month, then consecutive images within a month by day.
  // Consecutive grouping keeps the chosen sort order intact for name-based sorts.
  const sections = [];
  for (const img of images) {
    const monthKey = String(img.taken_at).slice(0, 7);
    let section = sections[sections.length - 1];
    if (!section || section.key !== monthKey) {
      section = { key: monthKey, days: [] };
      sections.push(section);
    }
    const dayKey = String(img.taken_at).slice(0, 10);
    let day = section.days[section.days.length - 1];
    if (!day || day.key !== dayKey) {
      day = { key: dayKey, items: [] };
      section.days.push(day);
    }
    day.items.push(img);
  }

  let remainingEager = 8;
  const parts = [];
  let sectionIndex = 0;
  for (const section of sections) {
    const [year, month] = section.key.split('-');
    const monthCount = section.days.reduce((sum, d) => sum + d.items.length, 0);
    const daysHtml = section.days.map((day) => {
      const date = parseLocalDate(day.key);
      const valid = !Number.isNaN(date.getTime());
      const dateLabel = valid ? `${date.getMonth() + 1}月${date.getDate()}日` : '未知日期';
      const weekday = valid ? weekdayName(date) : '';
      const cards = day.items.map((img) => {
        const html = cardHtml(img, {
          selected,
          tokens,
          viewerContext,
          eagerCount: remainingEager,
        });
        remainingEager -= 1;
        return html;
      }).join('');
      return `
      <div class="day-group">
        <div class="day-head">
          <span class="day-date">${escapeHtml(dateLabel)}</span>
          ${weekday ? `<span class="day-weekday">${escapeHtml(weekday)}</span>` : ''}
          <span class="day-count">${day.items.length} 张</span>
        </div>
        <div class="photo-grid">${cards}</div>
      </div>`;
    }).join('');

    parts.push(`
    <section class="month-section" data-month="${escapeHtml(section.key)}" id="month-${escapeHtml(section.key)}-${sectionIndex}">
      <div class="month-head">
        <h2 class="month-title"><span class="month-year">${escapeHtml(year)}</span><span class="month-month">${Number(month)}月</span></h2>
        <span class="month-count">${monthCount} 张</span>
        <span class="month-line"></span>
      </div>
      ${daysHtml}
    </section>`);
    sectionIndex += 1;
  }
  return parts.join('');
}

/* ------------------------------------------------------------------ */
/* Timeline                                                            */
/* ------------------------------------------------------------------ */

export function timelineHtml(timeline, activeMonth) {
  if (!timeline || timeline.length === 0) {
    return '<div class="timeline-empty">添加图片后，这里会按年月显示时间线，点击即可快速跳转。</div>';
  }
  const parts = [];
  let currentYear = null;
  for (const item of timeline) {
    if (item.year !== currentYear) {
      currentYear = item.year;
      parts.push(`<div class="tl-year">${item.year}</div>`);
    }
    const active = item.key === activeMonth;
    parts.push(`
      <button class="tl-item${active ? ' active' : ''}" type="button" data-month="${escapeHtml(item.key)}" title="${item.year}年${item.month}月 · ${item.count} 张图片">
        <span class="tl-dot"></span>
        <span class="tl-label">${item.month}月</span>
        <span class="tl-count">${item.count}</span>
      </button>`);
  }
  return parts.join('');
}
