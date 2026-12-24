async function request(url, options = {}) {
  const { method = 'GET', body, signal } = options;
  const init = { method, signal, headers: {} };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(url, init);
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new Error('无法连接到 Photo Flow 服务，请确认服务仍在运行');
  }
  let data = null;
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    try {
      data = await response.json();
    } catch {
      data = null;
    }
  }
  if (!response.ok) {
    const error = new Error(data?.error || `请求失败（${response.status}）`);
    error.status = response.status;
    throw error;
  }
  return data;
}

function queryString(params) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === null || value === undefined || value === '' || value === false) continue;
    search.set(key, value === true ? '1' : String(value));
  }
  const str = search.toString();
  return str ? `?${str}` : '';
}

export const api = {
  stats: () => request('/api/stats'),
  folders: () => request('/api/folders'),
  addFolder: (folderPath) => request('/api/folders', { method: 'POST', body: { path: folderPath } }),
  removeFolder: (id) => request(`/api/folders/${id}`, { method: 'DELETE' }),
  rescan: () => request('/api/rescan', { method: 'POST', body: {} }),
  tags: () => request('/api/tags'),
  createTag: (name, color) => request('/api/tags', { method: 'POST', body: { name, color } }),
  deleteTag: (id) => request(`/api/tags/${id}`, { method: 'DELETE' }),
  images: (params, signal) => request(`/api/images${queryString(params)}`, { signal }),
  image: (id, signal) => request(`/api/images/${id}`, { signal }),
  fsList: (folderPath) => request(`/api/fs/list${queryString({ path: folderPath })}`),
  batchTags: (payload) => request('/api/images/batch/tags', { method: 'POST', body: payload }),
  batchCopy: (payload) => request('/api/images/batch/copy', { method: 'POST', body: payload }),
  batchMove: (payload) => request('/api/images/batch/move', { method: 'POST', body: payload }),
  batchHide: (payload) => request('/api/images/batch/hide', { method: 'POST', body: payload }),
  batchDelete: (payload) => request('/api/images/batch/delete', { method: 'POST', body: payload }),
  imageTags: (id, payload) => request(`/api/images/${id}/tags`, { method: 'POST', body: payload }),
  reocr: (id) => request(`/api/images/${id}/reocr`, { method: 'POST', body: {} }),
};
