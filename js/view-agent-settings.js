// MERGE AI SCADA SYSTEM BUILDER — Agent / API Settings Modal & Summary Client (WinCC TIA Portal)
// Manages Local AI (Ollama / Qwen), Gemini API, and OpenAI API settings.
// Non-secret settings persist in ngx-projects.sqlite; API keys live in server memory / .env only.

import { escHtml } from './utils.js';
import { showToast } from './store.js';
import { winccIcon } from './wincc-icons.js';

const DEFAULT_AGENT_SETTINGS = Object.freeze({
  provider: 'ollama',
  ollamaBaseUrl: 'http://127.0.0.1:11434',
  ollamaModel: 'qwen2.5:3b',
  geminiModel: 'gemini-2.5-flash',
  geminiTimeoutSeconds: 90,
  geminiFallback: true,
  openaiModel: 'gpt-4.1-mini',
  geminiConfigured: false,
  openaiConfigured: false,
  ollamaDefault: 'http://127.0.0.1:11434',
});

const PRESET_OPENAI_MODELS = [
  { id: 'gpt-4.1-mini', displayName: 'GPT-4.1 mini' },
  { id: 'gpt-4.1', displayName: 'GPT-4.1' },
  { id: 'gpt-4o-mini', displayName: 'GPT-4o mini' },
  { id: 'gpt-4o', displayName: 'GPT-4o' },
];

let cachedSettings = { ...DEFAULT_AGENT_SETTINGS };

const modalState = {
  open: false,
  onUpdated: null,
  draft: null,
  showGeminiKey: false,
  showOpenaiKey: false,
  ollamaModels: [],
  geminiModels: [],
  openaiModels: [...PRESET_OPENAI_MODELS],
  loadingModels: false,
  testing: false,
  saving: false,
  clearingKey: false,
  testResult: null,
  modelsNotice: null,
  error: null,
};

function mergeSettings(raw) {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_AGENT_SETTINGS };
  return {
    ...DEFAULT_AGENT_SETTINGS,
    ...raw,
    geminiTimeoutSeconds: Number(raw.geminiTimeoutSeconds ?? DEFAULT_AGENT_SETTINGS.geminiTimeoutSeconds),
    geminiFallback: raw.geminiFallback !== undefined ? Boolean(raw.geminiFallback) : DEFAULT_AGENT_SETTINGS.geminiFallback,
    geminiConfigured: Boolean(raw.geminiConfigured),
    openaiConfigured: Boolean(raw.openaiConfigured),
  };
}

async function fetchJson(url, options = {}) {
  const res = await fetch(url, { credentials: 'same-origin', ...options });
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

export function getCachedAgentSettings() {
  return { ...cachedSettings };
}

export async function fetchAgentSettingsSummary() {
  try {
    const data = await fetchJson('/api/agent-settings');
    if (data && data.settings) {
      cachedSettings = mergeSettings(data.settings);
    }
  } catch {
    // Keep last known or default settings if backend is temporarily unreachable
  }
  return getCachedAgentSettings();
}

function activeProviderChipLabel(draft) {
  if (draft.provider === 'gemini') {
    return `Gemini · ${draft.geminiModel || DEFAULT_AGENT_SETTINGS.geminiModel}`;
  }
  if (draft.provider === 'openai') {
    return `OpenAI · ${draft.openaiModel || DEFAULT_AGENT_SETTINGS.openaiModel}`;
  }
  return `Local AI · ${draft.ollamaModel || DEFAULT_AGENT_SETTINGS.ollamaModel}`;
}

function ensureScrimElement() {
  let scrim = document.getElementById('agentSettingsScrim');
  if (!scrim) {
    scrim = document.createElement('div');
    scrim.id = 'agentSettingsScrim';
    scrim.className = 'scrim';
    document.body.appendChild(scrim);

    scrim.addEventListener('click', (e) => {
      if (e.target === scrim) closeAgentSettingsModal();
    });
  }
  return scrim;
}

function handleEscKey(e) {
  if (e.key === 'Escape' && modalState.open) {
    closeAgentSettingsModal();
  }
}

function closeAgentSettingsModal() {
  modalState.open = false;
  document.removeEventListener('keydown', handleEscKey);
  const scrim = document.getElementById('agentSettingsScrim');
  if (scrim) {
    scrim.classList.remove('open');
  }
}

function readVisibleInputsIntoDraft(scrim) {
  if (!scrim || !modalState.draft) return;
  const d = modalState.draft;
  const baseUrlEl = scrim.querySelector('#asOllamaBaseUrl');
  const ollamaModelEl = scrim.querySelector('#asOllamaModel');
  const geminiKeyEl = scrim.querySelector('#asGeminiKey');
  const geminiModelEl = scrim.querySelector('#asGeminiModel');
  const geminiTimeoutEl = scrim.querySelector('#asGeminiTimeout');
  const geminiFallbackEl = scrim.querySelector('#asGeminiFallback');
  const openaiKeyEl = scrim.querySelector('#asOpenaiKey');
  const openaiModelEl = scrim.querySelector('#asOpenaiModel');

  if (baseUrlEl) d.ollamaBaseUrl = baseUrlEl.value;
  if (ollamaModelEl) d.ollamaModel = ollamaModelEl.value;
  if (geminiKeyEl) d.geminiApiKey = geminiKeyEl.value;
  if (geminiModelEl) d.geminiModel = geminiModelEl.value;
  if (geminiTimeoutEl) d.geminiTimeoutSeconds = Number(geminiTimeoutEl.value || 90);
  if (geminiFallbackEl) d.geminiFallback = Boolean(geminiFallbackEl.checked);
  if (openaiKeyEl) d.openaiApiKey = openaiKeyEl.value;
  if (openaiModelEl) d.openaiModel = openaiModelEl.value;
}

async function handleLoadModels(provider, { quiet = false } = {}) {
  const scrim = document.getElementById('agentSettingsScrim');
  readVisibleInputsIntoDraft(scrim);
  const d = modalState.draft;
  if (!d) return;

  modalState.loadingModels = true;
  modalState.modelsNotice = null;
  if (!quiet) modalState.error = null;
  renderModalContent();

  try {
    const body = { provider };
    if (provider === 'ollama') {
      body.ollamaBaseUrl = (d.ollamaBaseUrl || '').trim() || DEFAULT_AGENT_SETTINGS.ollamaBaseUrl;
    } else if (provider === 'gemini') {
      if ((d.geminiApiKey || '').trim()) body.geminiApiKey = d.geminiApiKey.trim();
    } else if (provider === 'openai') {
      if ((d.openaiApiKey || '').trim()) body.openaiApiKey = d.openaiApiKey.trim();
    }

    const data = await fetchJson('/api/agent-settings/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    const models = Array.isArray(data.models) ? data.models : [];
    if (provider === 'ollama') {
      modalState.ollamaModels = models;
      if (!quiet) {
        modalState.modelsNotice = models.length
          ? `Found ${models.length} installed Ollama model${models.length === 1 ? '' : 's'}.`
          : 'No installed Ollama models found (ensure Ollama is running and run "ollama pull qwen2.5:3b").';
      }
    } else if (provider === 'gemini') {
      modalState.geminiModels = models;
      modalState.modelsNotice = models.length
        ? `Loaded ${models.length} Gemini text models.`
        : 'No Gemini models returned.';
    } else if (provider === 'openai') {
      modalState.openaiModels = models.length ? models : [...PRESET_OPENAI_MODELS];
      modalState.modelsNotice = `Loaded ${modalState.openaiModels.length} OpenAI models.`;
    }
  } catch (err) {
    if (!quiet) {
      modalState.error = err.message || `Failed to load ${provider} models.`;
    }
  } finally {
    modalState.loadingModels = false;
    if (modalState.open) renderModalContent();
  }
}

async function handleClearKey(which) {
  const scrim = document.getElementById('agentSettingsScrim');
  readVisibleInputsIntoDraft(scrim);
  modalState.clearingKey = true;
  modalState.error = null;
  renderModalContent();

  try {
    const payload = which === 'gemini' ? { clearGeminiKey: true } : { clearOpenaiKey: true };
    const data = await fetchJson('/api/agent-settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (data.settings) {
      cachedSettings = mergeSettings(data.settings);
      if (modalState.draft) {
        modalState.draft.geminiConfigured = cachedSettings.geminiConfigured;
        modalState.draft.openaiConfigured = cachedSettings.openaiConfigured;
        if (which === 'gemini') modalState.draft.geminiApiKey = '';
        else modalState.draft.openaiApiKey = '';
      }
      modalState.onUpdated?.(getCachedAgentSettings());
    }
    showToast(`${which === 'gemini' ? 'Gemini' : 'OpenAI'} API key cleared from server memory.`);
  } catch (err) {
    modalState.error = err.message || 'Failed to clear API key.';
  } finally {
    modalState.clearingKey = false;
    if (modalState.open) renderModalContent();
  }
}

async function handleTestConnection() {
  const scrim = document.getElementById('agentSettingsScrim');
  readVisibleInputsIntoDraft(scrim);
  const d = modalState.draft;
  if (!d) return;

  modalState.testing = true;
  modalState.error = null;
  modalState.testResult = null;
  renderModalContent();

  try {
    const body = { provider: d.provider };
    if (d.provider === 'ollama') {
      body.ollamaBaseUrl = (d.ollamaBaseUrl || '').trim() || DEFAULT_AGENT_SETTINGS.ollamaBaseUrl;
      body.ollamaModel = (d.ollamaModel || '').trim() || DEFAULT_AGENT_SETTINGS.ollamaModel;
    } else if (d.provider === 'gemini') {
      if ((d.geminiApiKey || '').trim()) body.geminiApiKey = d.geminiApiKey.trim();
      body.geminiModel = (d.geminiModel || '').trim() || DEFAULT_AGENT_SETTINGS.geminiModel;
      body.geminiTimeoutSeconds = Math.max(15, Math.min(180, Math.round(Number(d.geminiTimeoutSeconds) || 90)));
      body.geminiFallback = Boolean(d.geminiFallback);
    } else if (d.provider === 'openai') {
      if ((d.openaiApiKey || '').trim()) body.openaiApiKey = d.openaiApiKey.trim();
      body.openaiModel = (d.openaiModel || '').trim() || DEFAULT_AGENT_SETTINGS.openaiModel;
    }

    const res = await fetch('/api/agent-settings/test', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    modalState.testResult = {
      ok: Boolean(data.ok),
      message: data.message || data.error || (data.ok ? 'Connection OK.' : 'Connection test failed.'),
      model: data.usedModel || data.model || '',
      durationMs: Number.isFinite(Number(data.durationMs)) ? Number(data.durationMs) : null,
    };
  } catch (err) {
    modalState.testResult = {
      ok: false,
      message: err.message || 'Connection test failed.',
      model: '',
      durationMs: null,
    };
  } finally {
    modalState.testing = false;
    if (modalState.open) renderModalContent();
  }
}

async function handleSaveSettings() {
  const scrim = document.getElementById('agentSettingsScrim');
  readVisibleInputsIntoDraft(scrim);
  const d = modalState.draft;
  if (!d) return;

  modalState.saving = true;
  modalState.error = null;
  renderModalContent();

  try {
    const timeoutSec = Math.max(15, Math.min(180, Math.round(Number(d.geminiTimeoutSeconds) || 90)));
    const payload = {
      provider: d.provider,
      ollamaBaseUrl: (d.ollamaBaseUrl || '').trim() || DEFAULT_AGENT_SETTINGS.ollamaBaseUrl,
      ollamaModel: (d.ollamaModel || '').trim() || DEFAULT_AGENT_SETTINGS.ollamaModel,
      geminiModel: (d.geminiModel || '').trim() || DEFAULT_AGENT_SETTINGS.geminiModel,
      geminiTimeoutSeconds: timeoutSec,
      geminiFallback: Boolean(d.geminiFallback),
      openaiModel: (d.openaiModel || '').trim() || DEFAULT_AGENT_SETTINGS.openaiModel,
    };
    if ((d.geminiApiKey || '').trim()) {
      payload.geminiApiKey = d.geminiApiKey.trim();
    }
    if ((d.openaiApiKey || '').trim()) {
      payload.openaiApiKey = d.openaiApiKey.trim();
    }

    const data = await fetchJson('/api/agent-settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (data.settings) {
      cachedSettings = mergeSettings(data.settings);
    }
    const fresh = getCachedAgentSettings();
    modalState.onUpdated?.(fresh);
    showToast(`AI Provider Settings saved (${activeProviderChipLabel(fresh)}).`);
    closeAgentSettingsModal();
  } catch (err) {
    modalState.error = err.message || 'Failed to save settings.';
    modalState.saving = false;
    if (modalState.open) renderModalContent();
  }
}

function renderProviderTabHtml(d) {
  const busy = modalState.loadingModels || modalState.testing || modalState.saving || modalState.clearingKey;

  if (d.provider === 'ollama') {
    const models = modalState.ollamaModels;
    const hasCurrent = models.some((m) => m.id === d.ollamaModel);
    return `
      <div class="tia-alert-banner info" style="margin-bottom:8px;">
        <span style="display:inline-flex;align-items:center;gap:6px;">
          ${winccIcon('info', 13)}
          <span>100% local CPU inference via Ollama (zero external API key required).</span>
        </span>
      </div>

      <dl class="tia-prop-grid">
        <dt><label for="asOllamaBaseUrl">Ollama Base URL</label></dt>
        <dd>
          <input
            class="tia-input"
            id="asOllamaBaseUrl"
            type="text"
            placeholder="http://127.0.0.1:11434"
            value="${escHtml(d.ollamaBaseUrl || DEFAULT_AGENT_SETTINGS.ollamaBaseUrl)}"
            ${busy ? 'disabled' : ''}
          />
        </dd>

        <dt><label for="asOllamaModel">Model Name</label></dt>
        <dd style="flex-wrap:wrap;">
          <input
            class="tia-input"
            id="asOllamaModel"
            type="text"
            placeholder="qwen2.5:3b"
            value="${escHtml(d.ollamaModel || DEFAULT_AGENT_SETTINGS.ollamaModel)}"
            style="flex:1 1 180px;min-width:140px;"
            ${busy ? 'disabled' : ''}
          />
          <select
            class="tia-select"
            id="asOllamaModelSelect"
            aria-label="Installed Ollama models"
            style="width:210px;"
            ${busy ? 'disabled' : ''}
          >
            <option value="">${models.length ? 'Select installed model…' : 'No installed models loaded'}</option>
            ${!hasCurrent && d.ollamaModel ? `<option value="${escHtml(d.ollamaModel)}" selected>${escHtml(d.ollamaModel)} (configured)</option>` : ''}
            ${models.map((m) => {
              const sizeLabel = m.sizeGB ? ` (${m.sizeGB} GB)` : '';
              return `<option value="${escHtml(m.id)}" ${m.id === d.ollamaModel ? 'selected' : ''}>${escHtml(m.id)}${escHtml(sizeLabel)}</option>`;
            }).join('')}
          </select>
          <button class="tia-btn sm" type="button" id="asRefreshOllamaBtn" ${busy ? 'disabled' : ''}>
            ${winccIcon('refresh', 12)}
            <span>${modalState.loadingModels ? 'Loading…' : 'Refresh Models'}</span>
          </button>
        </dd>
      </dl>
    `;
  }

  if (d.provider === 'gemini') {
    const models = modalState.geminiModels;
    return `
      <dl class="tia-prop-grid">
        <dt><label for="asGeminiKey">Gemini API Key</label></dt>
        <dd style="flex-direction:column;align-items:stretch;gap:5px;">
          <div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap;">
            <input
              class="tia-input"
              id="asGeminiKey"
              type="${modalState.showGeminiKey ? 'text' : 'password'}"
              autocomplete="off"
              placeholder="${d.geminiConfigured ? 'Key configured in memory — paste new key to replace' : 'Paste GEMINI_API_KEY (AIza...)'}"
              value="${escHtml(d.geminiApiKey || '')}"
              style="flex:1 1 220px;min-width:160px;"
              ${busy ? 'disabled' : ''}
            />
            <span class="tia-badge ${d.geminiConfigured ? 'ok' : 'warn'}">${d.geminiConfigured ? 'CONFIGURED' : 'NOT SET'}</span>
            <button class="tia-btn sm" type="button" id="asToggleGeminiKeyBtn" ${busy ? 'disabled' : ''}>
              ${modalState.showGeminiKey ? 'Hide' : 'Show'}
            </button>
            <button class="tia-btn sm danger" type="button" id="asClearGeminiKeyBtn" ${(!d.geminiConfigured && !d.geminiApiKey) || busy ? 'disabled' : ''}>
              Clear Key
            </button>
          </div>
          <div style="font-size:10px;color:#596678;">Stored in server memory / .env only — never saved to SQLite or ZIP exports.</div>
        </dd>

        <dt><label for="asGeminiModel">Model</label></dt>
        <dd style="flex-wrap:wrap;">
          <input
            class="tia-input"
            id="asGeminiModel"
            type="text"
            placeholder="gemini-2.5-flash"
            value="${escHtml(d.geminiModel || DEFAULT_AGENT_SETTINGS.geminiModel)}"
            style="flex:1 1 170px;min-width:140px;"
            ${busy ? 'disabled' : ''}
          />
          <select
            class="tia-select"
            id="asGeminiModelSelect"
            aria-label="Gemini models"
            style="width:205px;"
            ${busy || !models.length ? 'disabled' : ''}
          >
            <option value="">${models.length ? 'Choose Gemini model…' : 'Click Load Models'}</option>
            ${models.map((m) => `<option value="${escHtml(m.id)}" ${m.id === d.geminiModel ? 'selected' : ''}>${escHtml(m.displayName && m.displayName !== m.id ? `${m.id} — ${m.displayName}` : m.id)}</option>`).join('')}
          </select>
          <button class="tia-btn sm" type="button" id="asLoadGeminiModelsBtn" ${busy ? 'disabled' : ''}>
            ${winccIcon('refresh', 12)}
            <span>${modalState.loadingModels ? 'Loading…' : 'Load Models'}</span>
          </button>
        </dd>

        <dt><label for="asGeminiTimeout">Timeout (15–180s)</label></dt>
        <dd style="flex-wrap:wrap;gap:12px;">
          <input
            class="tia-input mono"
            id="asGeminiTimeout"
            type="number"
            min="15"
            max="180"
            step="1"
            value="${escHtml(String(d.geminiTimeoutSeconds ?? 90))}"
            style="width:92px;"
            ${busy ? 'disabled' : ''}
          />
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:11px;color:#1b222c;cursor:pointer;">
            <input
              id="asGeminiFallback"
              type="checkbox"
              ${d.geminiFallback ? 'checked' : ''}
              ${busy ? 'disabled' : ''}
            />
            <span>Auto Flash Fallback (retry alternate Flash model on quota/overload)</span>
          </label>
        </dd>
      </dl>
    `;
  }

  // OpenAI tab
  const models = modalState.openaiModels.length ? modalState.openaiModels : PRESET_OPENAI_MODELS;
  return `
    <dl class="tia-prop-grid">
      <dt><label for="asOpenaiKey">OpenAI API Key</label></dt>
      <dd style="flex-direction:column;align-items:stretch;gap:5px;">
        <div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap;">
          <input
            class="tia-input"
            id="asOpenaiKey"
            type="${modalState.showOpenaiKey ? 'text' : 'password'}"
            autocomplete="off"
            placeholder="${d.openaiConfigured ? 'Key configured in memory — paste new key to replace' : 'Paste OPENAI_API_KEY (sk-...)'}"
            value="${escHtml(d.openaiApiKey || '')}"
            style="flex:1 1 220px;min-width:160px;"
            ${busy ? 'disabled' : ''}
          />
          <span class="tia-badge ${d.openaiConfigured ? 'ok' : 'warn'}">${d.openaiConfigured ? 'CONFIGURED' : 'NOT SET'}</span>
          <button class="tia-btn sm" type="button" id="asToggleOpenaiKeyBtn" ${busy ? 'disabled' : ''}>
            ${modalState.showOpenaiKey ? 'Hide' : 'Show'}
          </button>
          <button class="tia-btn sm danger" type="button" id="asClearOpenaiKeyBtn" ${(!d.openaiConfigured && !d.openaiApiKey) || busy ? 'disabled' : ''}>
            Clear Key
          </button>
        </div>
        <div style="font-size:10px;color:#596678;">Stored in server memory / .env only — never saved to SQLite or ZIP exports.</div>
      </dd>

      <dt><label for="asOpenaiModel">Model</label></dt>
      <dd style="flex-wrap:wrap;">
        <input
          class="tia-input"
          id="asOpenaiModel"
          type="text"
          list="asOpenaiModelList"
          placeholder="gpt-4.1-mini"
          value="${escHtml(d.openaiModel || DEFAULT_AGENT_SETTINGS.openaiModel)}"
          style="flex:1 1 170px;min-width:140px;"
          ${busy ? 'disabled' : ''}
        />
        <datalist id="asOpenaiModelList">
          ${models.map((m) => `<option value="${escHtml(m.id)}">${escHtml(m.displayName || m.id)}</option>`).join('')}
        </datalist>
        <select
          class="tia-select"
          id="asOpenaiModelSelect"
          aria-label="OpenAI models"
          style="width:185px;"
          ${busy ? 'disabled' : ''}
        >
          ${models.map((m) => `<option value="${escHtml(m.id)}" ${m.id === d.openaiModel ? 'selected' : ''}>${escHtml(m.id)}</option>`).join('')}
        </select>
        <button class="tia-btn sm" type="button" id="asLoadOpenaiModelsBtn" ${busy ? 'disabled' : ''}>
          ${winccIcon('refresh', 12)}
          <span>${modalState.loadingModels ? 'Loading…' : 'Load Models'}</span>
        </button>
      </dd>
    </dl>
  `;
}

function renderTestResultHtml() {
  const tr = modalState.testResult;
  if (!tr) return '';
  return `
    <div class="tia-alert-banner ${tr.ok ? 'ok' : 'crit'}" style="margin-bottom:0;flex-direction:column;align-items:stretch;gap:4px;">
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
        <span style="display:inline-flex;align-items:center;gap:4px;font-weight:700;">
          ${winccIcon(tr.ok ? 'check' : 'error', 13)}
          <span>${tr.ok ? 'Connection OK' : 'Connection Test Failed'}</span>
        </span>
        ${tr.model ? `<span class="tia-badge info">${escHtml(tr.model)}</span>` : ''}
        ${tr.durationMs !== null ? `<span class="tia-badge">${tr.durationMs} ms</span>` : ''}
      </div>
      <div style="font-size:11px;word-break:break-word;">${escHtml(tr.message)}</div>
    </div>
  `;
}

function renderModalContent() {
  const scrim = ensureScrimElement();
  const d = modalState.draft;
  if (!d) return;

  const busy = modalState.testing || modalState.saving || modalState.clearingKey;

  scrim.innerHTML = `
    <div class="modal-card wide" role="dialog" aria-modal="true" aria-labelledby="asModalTitle"
         style="max-height:84vh;display:flex;flex-direction:column;background:#f4f6f9;border:1px solid #7d8898;border-radius:1px;overflow:hidden;color:#1b222c;">
      <div class="tia-pane-header active-editor">
        <div class="tia-pane-header-left" style="min-width:0;">
          ${winccIcon('agent-settings', 13)}
          <span class="tia-pane-header-title" id="asModalTitle">Agent / API Settings</span>
          <span class="tia-badge info" style="margin-left:4px;">${escHtml(activeProviderChipLabel(d))}</span>
        </div>
        <button class="tia-pane-action-btn" type="button" id="asCloseBtn" aria-label="Close" title="Close">
          ${winccIcon('close', 12)}
        </button>
      </div>

      <div class="tia-subbar">
        <div class="tia-subbar-group" role="tablist" aria-label="AI Provider">
          <button class="tia-sub-tab ${d.provider === 'ollama' ? 'active' : ''}" type="button" role="tab" data-as-provider="ollama">
            Local AI (Ollama / Qwen)
          </button>
          <button class="tia-sub-tab ${d.provider === 'gemini' ? 'active' : ''}" type="button" role="tab" data-as-provider="gemini">
            Gemini API
          </button>
          <button class="tia-sub-tab ${d.provider === 'openai' ? 'active' : ''}" type="button" role="tab" data-as-provider="openai">
            OpenAI API
          </button>
        </div>
        <span class="tia-badge ok">ACTIVE: ${escHtml(String(d.provider || 'ollama').toUpperCase())}</span>
      </div>

      <div style="overflow-y:auto;flex:1;padding:10px;display:flex;flex-direction:column;gap:8px;">
        ${modalState.error ? `
          <div class="tia-alert-banner crit" role="alert" style="margin-bottom:0;">
            <span style="display:inline-flex;align-items:center;gap:6px;">
              ${winccIcon('error', 14)}
              <span>${escHtml(modalState.error)}</span>
            </span>
          </div>
        ` : ''}

        ${modalState.modelsNotice ? `
          <div class="tia-alert-banner info" style="margin-bottom:0;">
            <span style="display:inline-flex;align-items:center;gap:6px;">
              ${winccIcon('info', 13)}
              <span>${escHtml(modalState.modelsNotice)}</span>
            </span>
          </div>
        ` : ''}

        <section class="tia-fieldset" style="margin-bottom:0;">
          <div class="tia-fieldset-title">
            <span style="display:inline-flex;align-items:center;gap:5px;">
              ${winccIcon('properties', 13)}
              <span>Provider Parameters (${escHtml(String(d.provider || 'ollama').toUpperCase())})</span>
            </span>
            <span style="font-size:10px;color:#596678;font-weight:500;">PERSISTED IN SQLITE · KEYS IN MEMORY ONLY</span>
          </div>
          ${renderProviderTabHtml(d)}
        </section>

        ${renderTestResultHtml()}
      </div>

      <div style="padding:7px 10px;border-top:1px solid #a4afbe;background:#e8edf4;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;flex-shrink:0;">
        <button class="tia-btn" type="button" id="asTestBtn" ${busy ? 'disabled' : ''}>
          ${winccIcon('diagnostics', 13)}
          <span>${modalState.testing ? 'Testing Connection…' : 'Test Connection'}</span>
        </button>
        <div style="display:flex;gap:6px;align-items:center;">
          <button class="tia-btn" type="button" id="asCancelBtn" ${modalState.saving ? 'disabled' : ''}>Cancel</button>
          <button class="tia-btn primary" type="button" id="asSaveBtn" ${busy ? 'disabled' : ''}>
            ${winccIcon('save', 12)}
            <span>${modalState.saving ? 'Saving…' : 'Save Settings'}</span>
          </button>
        </div>
      </div>
    </div>
  `;

  // Wire events
  scrim.querySelector('#asCloseBtn')?.addEventListener('click', closeAgentSettingsModal);
  scrim.querySelector('#asCancelBtn')?.addEventListener('click', closeAgentSettingsModal);
  scrim.querySelector('#asTestBtn')?.addEventListener('click', () => {
    void handleTestConnection();
  });
  scrim.querySelector('#asSaveBtn')?.addEventListener('click', () => {
    void handleSaveSettings();
  });

  scrim.querySelectorAll('[data-as-provider]').forEach((btn) => {
    btn.addEventListener('click', () => {
      readVisibleInputsIntoDraft(scrim);
      const next = btn.getAttribute('data-as-provider');
      if (next && next !== modalState.draft.provider) {
        modalState.draft.provider = next;
        modalState.testResult = null;
        modalState.modelsNotice = null;
        modalState.error = null;
        renderModalContent();
      }
    });
  });

  // Ollama controls
  scrim.querySelector('#asOllamaModelSelect')?.addEventListener('change', (e) => {
    if (e.target.value) {
      modalState.draft.ollamaModel = e.target.value;
      const inp = scrim.querySelector('#asOllamaModel');
      if (inp) inp.value = e.target.value;
    }
  });
  scrim.querySelector('#asRefreshOllamaBtn')?.addEventListener('click', () => {
    void handleLoadModels('ollama');
  });

  // Gemini controls
  scrim.querySelector('#asToggleGeminiKeyBtn')?.addEventListener('click', () => {
    readVisibleInputsIntoDraft(scrim);
    modalState.showGeminiKey = !modalState.showGeminiKey;
    renderModalContent();
  });
  scrim.querySelector('#asClearGeminiKeyBtn')?.addEventListener('click', () => {
    void handleClearKey('gemini');
  });
  scrim.querySelector('#asGeminiModelSelect')?.addEventListener('change', (e) => {
    if (e.target.value) {
      modalState.draft.geminiModel = e.target.value;
      const inp = scrim.querySelector('#asGeminiModel');
      if (inp) inp.value = e.target.value;
    }
  });
  scrim.querySelector('#asLoadGeminiModelsBtn')?.addEventListener('click', () => {
    void handleLoadModels('gemini');
  });

  // OpenAI controls
  scrim.querySelector('#asToggleOpenaiKeyBtn')?.addEventListener('click', () => {
    readVisibleInputsIntoDraft(scrim);
    modalState.showOpenaiKey = !modalState.showOpenaiKey;
    renderModalContent();
  });
  scrim.querySelector('#asClearOpenaiKeyBtn')?.addEventListener('click', () => {
    void handleClearKey('openai');
  });
  scrim.querySelector('#asOpenaiModelSelect')?.addEventListener('change', (e) => {
    if (e.target.value) {
      modalState.draft.openaiModel = e.target.value;
      const inp = scrim.querySelector('#asOpenaiModel');
      if (inp) inp.value = e.target.value;
    }
  });
  scrim.querySelector('#asLoadOpenaiModelsBtn')?.addEventListener('click', () => {
    void handleLoadModels('openai');
  });
}

export function openAgentSettingsModal(onUpdated) {
  modalState.onUpdated = typeof onUpdated === 'function' ? onUpdated : null;
  modalState.open = true;
  modalState.showGeminiKey = false;
  modalState.showOpenaiKey = false;
  modalState.testResult = null;
  modalState.modelsNotice = null;
  modalState.error = null;
  modalState.draft = {
    ...getCachedAgentSettings(),
    geminiApiKey: '',
    openaiApiKey: '',
  };

  const scrim = ensureScrimElement();
  scrim.classList.add('open');
  document.addEventListener('keydown', handleEscKey);
  renderModalContent();

  // Hydrate latest settings from server and auto-discover Ollama models when active
  void fetchAgentSettingsSummary().then((latest) => {
    if (!modalState.open) return;
    modalState.draft = {
      ...latest,
      geminiApiKey: modalState.draft?.geminiApiKey || '',
      openaiApiKey: modalState.draft?.openaiApiKey || '',
    };
    renderModalContent();
    if (latest.provider === 'ollama' && modalState.ollamaModels.length === 0) {
      void handleLoadModels('ollama', { quiet: true });
    }
  });
}
