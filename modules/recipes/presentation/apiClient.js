// Thin HTTP client adapter for the Recipes presentation layer.
// Pure browser ES module: zero frameworks, zero host-store imports, zero business logic.

export function createRecipesApiClient({ apiBase, projectId, signal, getHeaders }) {
  const base = String(apiBase || '/api/modules/recipes').replace(/\/+$/, '');
  const pid = String(projectId || '').trim();

  function buildUrl(subPath, params = {}) {
    const qs = new URLSearchParams();
    if (pid) qs.set('projectId', pid);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && String(v) !== '') {
        qs.set(k, String(v));
      }
    }
    const qStr = qs.toString();
    return `${base}${subPath}${qStr ? `?${qStr}` : ''}`;
  }

  async function requestJson(subPath, { method = 'GET', params = {}, body = undefined } = {}) {
    const extra = body !== undefined ? { 'Content-Type': 'application/json' } : {};
    const headers = typeof getHeaders === 'function' ? getHeaders(extra) : extra;
    const opts = {
      method,
      credentials: 'same-origin',
      signal,
      headers,
    };
    if (body !== undefined) {
      opts.body = JSON.stringify(pid ? { ...body, projectId: pid } : body);
    }
    const res = await fetch(buildUrl(subPath, params), opts);
    let data = {};
    try {
      data = await res.json();
    } catch {
      data = {};
    }
    if (!res.ok || data.ok === false) {
      const err = new Error(data.error || `Request failed (HTTP ${res.status})`);
      err.status = res.status;
      err.code = data.code || '';
      err.data = data;
      throw err;
    }
    return data;
  }

  async function downloadText(subPath, { params = {} } = {}) {
    const headers = typeof getHeaders === 'function' ? getHeaders({}) : {};
    const res = await fetch(buildUrl(subPath, params), {
      method: 'GET',
      credentials: 'same-origin',
      signal,
      headers,
    });
    if (!res.ok) {
      let msg = `Download failed (HTTP ${res.status})`;
      try {
        const j = await res.json();
        if (j?.error) msg = j.error;
      } catch {
        // Keep HTTP error text
      }
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    return {
      text: await res.text(),
      contentType: res.headers.get('content-type') || 'text/plain',
      contentDisposition: res.headers.get('content-disposition') || '',
    };
  }

  return {
    buildUrl,
    requestJson,
    downloadText,
  };
}
