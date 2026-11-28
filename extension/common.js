// Shared settings helpers (popup, options, background).
const OCL_DEFAULTS = {
  serverUrl: 'http://127.0.0.1:14580',
  token: '',
  quickTemplate: '',
  includeHighlights: true,
  inlineHighlights: false,
  lastTemplate: '',
};

async function oclSettings() {
  const got = await chrome.storage.local.get('settings');
  return { ...OCL_DEFAULTS, ...(got.settings || {}) };
}

async function oclSaveSettings(patch) {
  const cur = await oclSettings();
  const next = { ...cur, ...patch };
  await chrome.storage.local.set({ settings: next });
  return next;
}

async function oclFetch(path, { method = 'GET', body, timeoutMs = 60000 } = {}) {
  const s = await oclSettings();
  if (!s.serverUrl) throw new Error('Set the server URL in the options page');
  const url = s.serverUrl.replace(/\/+$/, '') + path;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json', ...(s.token ? { Authorization: 'Bearer ' + s.token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctl.signal,
      credentials: 'omit',
      cache: 'no-store',
    });
    let data = {};
    try { data = await res.json(); } catch (_) { data = { ok: false, error: `HTTP ${res.status}` }; }
    if (!res.ok && data.ok === undefined) data.ok = false;
    if (!res.ok && !data.error) data.error = `HTTP ${res.status}`;
    data.status = res.status;
    return data;
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? 'Server timed out' : `Cannot reach ${url}: ${e.message}` };
  } finally {
    clearTimeout(timer);
  }
}
