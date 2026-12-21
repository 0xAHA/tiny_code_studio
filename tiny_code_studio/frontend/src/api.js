// Thin client for server.py. All URLs are relative so ingress path prefixes just work.

async function call(method, path, body, raw = false) {
  const opts = { method, headers: {} };
  if (body !== undefined) {
    if (raw) {
      opts.body = body;
    } else {
      opts.body = JSON.stringify(body);
      opts.headers['Content-Type'] = 'application/json';
    }
  }
  const res = await fetch(`api/${path}`, opts);
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text.slice(0, 300) };
  }
  if (!res.ok) {
    const err = new Error(data?.error || `${res.status} ${res.statusText}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

const qs = (o) => new URLSearchParams(o).toString();

export const api = {
  info: () => call('GET', 'info'),
  list: (path = '') => call('GET', `list?${qs({ path })}`),
  read: (path) => call('GET', `file?${qs({ path })}`),
  write: (path, content, mtime, force = false) => call('PUT', 'file', { path, content, mtime, force }),
  stat: (paths) => call('POST', 'stat', { paths }),
  create: (path, dir = false) => call('POST', 'create', { path, dir }),
  rename: (from, to) => call('POST', 'rename', { from, to }),
  remove: (path) => call('POST', 'delete', { path }),
  upload: (folder, file, overwrite = false) =>
    call('POST', `upload?${qs({ path: folder, name: file.name, overwrite: overwrite ? '1' : '0' })}`, file, true),
  files: () => call('GET', 'files'),
  search: (params) => call('GET', `search?${qs(params)}`),
  rawUrl: (path, download = false) => `api/raw?${qs({ path, ...(download ? { download: '1' } : {}) })}`,
  ha: {
    entities: (refresh = false) => call('GET', `ha/entities${refresh ? '?refresh=1' : ''}`),
    services: () => call('GET', 'ha/services'),
    secrets: () => call('GET', 'ha/secrets'),
    check: () => call('POST', 'ha/check'),
    restart: () => call('POST', 'ha/restart'),
    reload: () => call('POST', 'ha/reload'),
  },
};

// Path helpers for virtual paths like "homeassistant/packages/lights.yaml".
export const basename = (p) => p.slice(p.lastIndexOf('/') + 1);
export const dirname = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
export const extname = (p) => {
  const b = basename(p);
  const i = b.lastIndexOf('.');
  return i > 0 ? b.slice(i + 1).toLowerCase() : '';
};
export const joinPath = (dir, name) => (dir ? `${dir}/${name}` : name);

export function normalize(path) {
  const out = [];
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}
