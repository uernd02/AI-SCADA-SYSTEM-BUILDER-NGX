// MERGE AI SCADA SYSTEM BUILDER — AI Prompt Studio (Siemens TIA Portal / WinCC RT Professional)
// Exports: renderBuilder(pane, ctx), renderSectorDiagramSvg()
// Real AI prompt analysis via POST /api/ai-project/create-from-prompt with immediate Project Tree sync.

import { escHtml } from './utils.js';
import { showToast } from './store.js';
import { winccIcon } from './wincc-icons.js';
import { normalizeProtocolLabel } from './project-tree-grouping.js';
import {
  getCachedAgentSettings,
  fetchAgentSettingsSummary,
} from './view-agent-settings.js';

// Safe stub retained so legacy callers importing renderSectorDiagramSvg never break.
export function renderSectorDiagramSvg() {
  return '';
}

const promptUi = {
  promptText: '',
  analyzing: false,
  error: null,
  result: null, // { project, devices, aiMeta, createdAt }
  settingsHydrated: false,
};

let stylesInjected = false;
function ensurePromptStudioStyles() {
  if (stylesInjected || typeof document === 'undefined') return;
  stylesInjected = true;
  if (document.getElementById('tia-prompt-studio-styles')) return;
  const style = document.createElement('style');
  style.id = 'tia-prompt-studio-styles';
  style.textContent = `
    .tia-prompt-studio {
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-width: 0;
    }
    .tia-prompt-split {
      display: grid;
      grid-template-columns: minmax(0, 46fr) minmax(0, 54fr);
      gap: 8px;
      align-items: stretch;
      min-width: 0;
    }
    .tia-prompt-split > * {
      min-width: 0;
      display: flex;
      flex-direction: column;
    }
    .tia-prompt-pane-fieldset {
      margin-bottom: 0;
      display: flex;
      flex-direction: column;
      flex: 1;
    }
    .tia-prompt-textarea {
      flex: 1;
      min-height: 224px;
      font-family: var(--font-sans, 'Segoe UI', Tahoma, Arial, sans-serif);
      font-size: 11.5px;
      line-height: 1.48;
      padding: 7px 8px;
      resize: vertical;
    }
    .tia-prompt-actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      margin-top: 8px;
      padding-top: 8px;
      border-top: 1px solid #d5dce6;
    }
    .tia-prompt-progress-track {
      width: 100%;
      height: 7px;
      background: #dfe5ee;
      border: 1px solid #a4afbe;
      overflow: hidden;
      position: relative;
    }
    .tia-prompt-progress-bar {
      position: absolute;
      top: 0;
      left: 0;
      height: 100%;
      width: 34%;
      background: linear-gradient(90deg, #2d5991 0%, #4b7bb5 50%, #2d5991 100%);
      animation: tiaPromptSweep 1.25s linear infinite;
    }
    @keyframes tiaPromptSweep {
      0%   { transform: translateX(-105%); }
      100% { transform: translateX(310%); }
    }
    @media (max-width: 960px) {
      .tia-prompt-split {
        grid-template-columns: minmax(0, 1fr);
      }
    }
  `;
  document.head.appendChild(style);
}

function formatActiveProvider(settings) {
  const s = settings || getCachedAgentSettings();
  const p = String(s?.provider || 'ollama').toLowerCase();
  if (p === 'gemini') {
    return {
      provider: 'Gemini',
      model: s?.geminiModel || 'gemini-2.5-flash',
      label: `Gemini · ${s?.geminiModel || 'gemini-2.5-flash'}`,
    };
  }
  if (p === 'openai') {
    return {
      provider: 'OpenAI',
      model: s?.openaiModel || 'gpt-4.1-mini',
      label: `OpenAI · ${s?.openaiModel || 'gpt-4.1-mini'}`,
    };
  }
  return {
    provider: 'Ollama',
    model: s?.ollamaModel || 'qwen2.5:3b',
    label: `Ollama · ${s?.ollamaModel || 'qwen2.5:3b'}`,
  };
}

function logShellInfo(level, msg) {
  const shell = window.__winccShell;
  if (!shell) return;
  if (typeof shell.logInfo === 'function') shell.logInfo(level, msg);
  else if (typeof shell.winccLogInfo === 'function') shell.winccLogInfo(level, msg);
}

function openAnalyzedDevice(deviceId, ctx) {
  const res = promptUi.result;
  if (!res?.project) return;
  window.__mergeActiveAiProject = res.project;
  window.__mergeAiProjectReload = true;

  const shell = window.__winccShell;
  const activeShellId = shell?.getState?.()?.activeProject?.id;
  const mainShellId = shell?.getHierarchyState?.()?.mainProject?.id;
  const isLoadedInShell =
    String(activeShellId || '') === String(res.project.id) ||
    String(mainShellId || '') === String(res.project.id);
  if (deviceId && shell && typeof shell.selectDevice === 'function' && isLoadedInShell) {
    shell.selectDevice(deviceId, res.project.id);
    return;
  }
  if (typeof ctx?.openAiProject === 'function') {
    ctx.openAiProject(res.project, 'collectors', deviceId || null, {
      isExisting: false,
      devicesFromAi: res.devices || [],
    });
  }
}

function openAnalyzedComm(ctx) {
  const res = promptUi.result;
  if (!res?.project) return;
  window.__mergeActiveAiProject = res.project;
  window.__mergeAiProjectReload = true;

  const shell = window.__winccShell;
  const activeShellId = shell?.getState?.()?.activeProject?.id;
  const mainShellId = shell?.getHierarchyState?.()?.mainProject?.id;
  const isLoadedInShell =
    String(activeShellId || '') === String(res.project.id) ||
    String(mainShellId || '') === String(res.project.id);
  if (shell && typeof shell.openCommunicationAndTags === 'function' && isLoadedInShell) {
    shell.openCommunicationAndTags(res.project.id);
    return;
  }
  if (typeof ctx?.openAiProject === 'function') {
    ctx.openAiProject(res.project, 'collectors', null, {
      isExisting: false,
      devicesFromAi: res.devices || [],
    });
  }
}

function renderOutputBodyHtml() {
  const prov = formatActiveProvider(getCachedAgentSettings());

  if (promptUi.analyzing) {
    return `
      <div class="tia-alert-banner info" style="margin-bottom:8px;">
        <div style="display:inline-flex;align-items:center;gap:6px;font-weight:600;">
          ${winccIcon('compile', 14)}
          <span>Analyzing requirements via configured AI agent...</span>
        </div>
        <span class="tia-badge info">${escHtml(prov.label)}</span>
      </div>
      <div class="tia-prompt-progress-track" role="progressbar" aria-busy="true" aria-label="Analyzing requirements">
        <div class="tia-prompt-progress-bar"></div>
      </div>
      <div style="margin-top:10px;padding:8px 10px;background:#f4f6f9;border:1px solid #c8d0dc;font-size:11px;color:#364252;display:flex;flex-direction:column;gap:4px;">
        <div><strong>Pipeline Stages:</strong></div>
        <div>1. Interpreting plant architecture, device list, brands/models, and protocols</div>
        <div>2. Cross-referencing local SQLite Device Knowledge Catalog profiles</div>
        <div>3. Creating project &amp; device records in SQLite and updating Project Tree</div>
      </div>
    `;
  }

  if (promptUi.error) {
    return `
      <div class="tia-alert-banner crit" role="alert">
        <div style="display:flex;align-items:center;gap:6px;flex:1 1 240px;min-width:0;">
          ${winccIcon('error', 14)}
          <span style="overflow-wrap:anywhere;">${escHtml(promptUi.error)}</span>
        </div>
        <button type="button" class="tia-btn sm primary" id="builderAiErrSettingsBtn">
          ${winccIcon('agent-settings', 12)}
          <span>Agent Settings</span>
        </button>
      </div>
      <div class="tia-empty-state" style="flex:1;justify-content:center;">
        <span style="color:#596678;">Verify your active AI provider (${escHtml(prov.label)}) in Agent Settings, or adjust your prompt and retry.</span>
      </div>
    `;
  }

  const res = promptUi.result;
  if (res && res.project) {
    const project = res.project;
    const devices = Array.isArray(res.devices) ? res.devices : [];
    const subScadas = Array.isArray(res.subScadas) ? res.subScadas : [];
    const devCount = devices.length;
    const tagLimText = project.tagLimit !== null && project.tagLimit !== undefined ? String(project.tagLimit) : 'Unlimited';
    const providerUsed = res.aiMeta?.provider
      ? `${res.aiMeta.provider}${res.aiMeta.model ? ` · ${res.aiMeta.model}` : ''}`
      : prov.label;
    const firstDevId = devices[0]?.id || '';

    return `
      <div class="tia-alert-banner ok" role="status" style="margin-bottom:8px;">
        <div style="display:flex;align-items:flex-start;gap:6px;flex:1 1 260px;min-width:0;">
          <span style="display:inline-flex;margin-top:1px;">${winccIcon('check', 14)}</span>
          <span style="font-weight:600;overflow-wrap:anywhere;">
            Work done. ${devCount} ${devCount === 1 ? 'device' : 'devices'} analyzed for '${escHtml(project.name || project.id)}'${subScadas.length ? ` with ${subScadas.length} Sub-SCADA${subScadas.length === 1 ? '' : 's'}` : ''}. Now configure devices and connection setup.
          </span>
        </div>
        <div style="display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap;">
          <span class="tia-badge ok">Tag Limit: ${escHtml(tagLimText)}</span>
          <span class="tia-badge info">${escHtml(providerUsed)}</span>
        </div>
      </div>

      ${subScadas.length > 0 ? `
        <div class="tia-alert-banner info" style="margin-bottom:8px;padding:6px 8px;">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;">
            <span style="display:inline-flex;align-items:center;gap:5px;font-weight:700;color:#1d242e;">
              ${winccIcon('project', 13)}
              <span>Sub-SCADA Projects Created (${subScadas.length}):</span>
            </span>
            ${subScadas.map((s) => `<span class="tia-badge ok">${escHtml(s.name || s.id)}</span>`).join('')}
          </div>
          <button type="button" class="tia-btn sm primary" id="builderBannerAssignSubBtn">
            ${winccIcon('compile', 12)}
            <span>Assign Devices</span>
          </button>
        </div>
      ` : ''}

      <div style="overflow:auto;max-height:290px;border:1px solid #a4afbe;background:#ffffff;">
        <table class="tia-grid" style="border:none;">
          <thead>
            <tr>
              <th style="width:34px;">#</th>
              <th>Device Name</th>
              <th>Type</th>
              <th>Brand</th>
              <th>Model</th>
              <th>Protocol</th>
              <th style="width:94px;">Action</th>
            </tr>
          </thead>
          <tbody>
            ${devices.length
              ? devices.map((dev, idx) => {
                  const devId = String(dev.id || '');
                  const devName = dev.name || dev.device_name || devId || `Device ${idx + 1}`;
                  const devType = dev.deviceType || dev.device_type || dev.type || '—';
                  const brand = dev.brand || dev.manufacturer || '—';
                  const model = dev.model || '—';
                  const protoLabel = normalizeProtocolLabel(dev.protocol || dev.driver || '');
                  const isAssignedProto = protoLabel !== 'Unassigned';
                  return `
                    <tr>
                      <td class="mono" style="color:#596678;">${idx + 1}</td>
                      <td><strong>${escHtml(devName)}</strong></td>
                      <td>${escHtml(devType)}</td>
                      <td>${escHtml(brand)}</td>
                      <td class="mono">${escHtml(model)}</td>
                      <td><span class="tia-badge ${isAssignedProto ? 'info' : ''}">${escHtml(protoLabel)}</span></td>
                      <td>
                        <button type="button" class="tia-btn sm primary" data-cfg-device="${escHtml(devId)}">
                          ${winccIcon('devices', 12)}
                          <span>Configure</span>
                        </button>
                      </td>
                    </tr>
                  `;
                }).join('')
              : `
                <tr>
                  <td colspan="7" style="text-align:center;color:#596678;padding:14px;">
                    No devices were extracted from the prompt. Open Communication &amp; Tags to add devices manually.
                  </td>
                </tr>
              `}
          </tbody>
        </table>
      </div>

      <div class="tia-prompt-actions">
        <span style="font-size:10.5px;color:#596678;">
          Project tree synced under <strong>Devices &amp; networks</strong>${subScadas.length ? ' and <strong>Sub-SCADA Projects</strong>' : ''}. Configure each device or manage all tags below.
        </span>
        <div style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;">
          ${subScadas.length > 0 ? `
            <button type="button" class="tia-btn primary" id="builderAssignSubScadaBtn">
              ${winccIcon('project', 13)}
              <span>Assign Devices to Sub-SCADAs</span>
            </button>
          ` : ''}
          <button type="button" class="tia-btn ${subScadas.length > 0 ? '' : 'primary'}" id="builderCfgFirstDevBtn" ${!firstDevId ? 'disabled' : ''}>
            ${winccIcon('devices', 13)}
            <span>Configure First Device</span>
          </button>
          <button type="button" class="tia-btn" id="builderOpenCommBtn">
            ${winccIcon('comm', 13)}
            <span>Open Communication &amp; Tags</span>
          </button>
        </div>
      </div>
    `;
  }

  return `
    <div class="tia-empty-state" style="flex:1;justify-content:center;min-height:224px;">
      <span style="color:#2d5991;display:inline-flex;">${winccIcon('ai-prompt', 24)}</span>
      <div style="font-size:12px;font-weight:700;color:#1d242e;">No Engineering Analysis Run Yet</div>
      <div style="max-width:410px;line-height:1.45;color:#4a5869;">
        Enter your plant architecture, controllers, VFDs, meters, sensors, and protocols in the
        <strong>Engineer Prompt</strong> pane, then click <strong>Send Configuration (AI)</strong>.
      </div>
      <div style="font-size:10.5px;color:#596678;">
        Analyzed devices will appear here and sync automatically into the left Project Tree.
      </div>
    </div>
  `;
}

async function runAiAnalysis(pane, ctx) {
  if (promptUi.analyzing) return;
  const reqEl = pane.querySelector('#builderReqText');
  const promptText = String(reqEl ? reqEl.value : promptUi.promptText || '').trim();
  promptUi.promptText = reqEl ? reqEl.value : promptUi.promptText;

  if (!promptText) {
    showToast('Enter plant devices and requirements before sending configuration to AI.');
    reqEl?.focus();
    return;
  }

  promptUi.analyzing = true;
  promptUi.error = null;
  window.__winccShell?.setStatusText?.('Analyzing plant requirements via configured AI agent...', 'warn');
  logShellInfo('info', `Submitting AI prompt specification (${promptText.length} chars)`);
  renderBuilder(pane, ctx);

  try {
    const res = await fetch('/api/ai-project/create-from-prompt', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: promptText }),
    });
    const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    if (!res.ok || !data.ok || !data.project) {
      throw new Error(data.error || `AI project creation failed (HTTP ${res.status}).`);
    }

    const devices = Array.isArray(data.devices) ? data.devices : [];
    const subScadas = Array.isArray(data.subScadas) ? data.subScadas : [];
    promptUi.result = {
      project: data.project,
      devices,
      subScadas,
      protocolAssignmentsSummary: data.protocolAssignmentsSummary || null,
      aiMeta: data.aiMeta || null,
      createdAt: new Date().toISOString(),
    };
    promptUi.error = null;

    // Immediately sync Project Tree & active project state WITHOUT leaving Prompt Studio
    window.__mergeActiveAiProject = data.project;
    window.__mergeAiProjectReload = true;
    await window.__winccShell?.syncProject?.(data.project, {
      isExisting: false,
      devicesFromAi: devices,
      subScadas,
    });
    ctx?.refreshProjectModulesNav?.();

    const subSuffix = subScadas.length > 0 ? ` and ${subScadas.length} Sub-SCADA${subScadas.length === 1 ? '' : 's'}` : '';
    const summaryMsg = `Work done. ${devices.length} ${devices.length === 1 ? 'device' : 'devices'}${subSuffix} analyzed for '${data.project.name || data.project.id}'. Now configure devices and connection setup.`;
    logShellInfo('ok', summaryMsg);
    window.__winccShell?.setStatusText?.(summaryMsg, 'ok');
    showToast(summaryMsg);
  } catch (err) {
    const errMsg = err?.message || 'Failed to analyze prompt with configured AI agent.';
    promptUi.error = errMsg;
    logShellInfo('error', `AI analysis failed: ${errMsg}`);
    window.__winccShell?.setStatusText?.(`AI analysis error: ${errMsg}`, 'error');
    showToast(errMsg);
  } finally {
    promptUi.analyzing = false;
    if (pane && pane.isConnected) {
      renderBuilder(pane, ctx);
    }
  }
}

export function renderBuilder(pane, ctx) {
  if (!pane) return;
  ensurePromptStudioStyles();

  if (!promptUi.settingsHydrated) {
    promptUi.settingsHydrated = true;
    void fetchAgentSettingsSummary().then((latest) => {
      const badgeEl = pane.querySelector('#builderActiveProviderBadge');
      if (badgeEl && pane.isConnected) {
        badgeEl.textContent = formatActiveProvider(latest).label;
      }
    });
  }

  const prov = formatActiveProvider(getCachedAgentSettings());
  const outputBadge = promptUi.analyzing
    ? '<span class="tia-badge warn">ANALYZING</span>'
    : promptUi.error
      ? '<span class="tia-badge crit">ERROR</span>'
      : promptUi.result?.project
        ? `<span class="tia-badge ok">${(promptUi.result.devices || []).length} DEVICES READY</span>`
        : '<span class="tia-badge offline">STANDBY</span>';

  pane.innerHTML = `
    <div class="tia-prompt-studio" id="builderPromptStudio">
      <div class="tia-subbar" style="border:1px solid #a4afbe;">
        <div class="tia-subbar-group">
          <span style="display:inline-flex;align-items:center;gap:5px;font-weight:700;color:#1d242e;">
            ${winccIcon('ai-prompt', 14)}
            <span>Prompt Specification</span>
          </span>
          <span class="tia-badge info" id="builderActiveProviderBadge" title="Active AI Engineering Provider">${escHtml(prov.label)}</span>
        </div>
        <div class="tia-subbar-group" role="tablist" aria-label="Prompt Studio Views">
          <div class="tia-sub-tab active" role="tab" aria-selected="true">
            ${winccIcon('ai-prompt', 13)}
            <span>Prompt Specification</span>
          </div>
          <div class="tia-sub-tab" id="builderAgentSettingsTab" role="tab" aria-selected="false" tabindex="0">
            ${winccIcon('agent-settings', 13)}
            <span>Agent Settings</span>
          </div>
        </div>
      </div>

      <div class="tia-prompt-split">
        <section class="tia-fieldset tia-prompt-pane-fieldset">
          <div class="tia-fieldset-title">
            <span style="display:inline-flex;align-items:center;gap:5px;">
              ${winccIcon('edit', 13)}
              <span>Engineer Prompt (Describe Plant, Devices &amp; Requirements)</span>
            </span>
            <span class="tia-badge" id="builderCharCount">${promptUi.promptText.length} chars</span>
          </div>

          <textarea
            id="builderReqText"
            class="tia-textarea tia-prompt-textarea"
            rows="10"
            placeholder="Describe your plant, controllers, VFDs, meters, sensors, and protocols in English, Bangla, or Banglish..."
            ${promptUi.analyzing ? 'disabled' : ''}
          >${escHtml(promptUi.promptText)}</textarea>

          <div class="tia-prompt-actions">
            <span style="font-size:10.5px;color:#596678;">
              Ctrl+Enter to submit · Creates project &amp; verified devices in SQLite
            </span>
            <div style="display:inline-flex;align-items:center;gap:6px;">
              ${(promptUi.promptText || promptUi.result || promptUi.error) && !promptUi.analyzing ? `
                <button type="button" class="tia-btn" id="builderClearPromptBtn">
                  ${winccIcon('close', 12)}
                  <span>Clear</span>
                </button>
              ` : ''}
              <button
                type="button"
                id="builderAiSendConfigBtn"
                class="tia-btn primary"
                ${promptUi.analyzing ? 'disabled' : ''}
              >
                ${winccIcon('ai-prompt', 13)}
                <span>${promptUi.analyzing ? 'Analyzing…' : 'Send Configuration (AI)'}</span>
              </button>
            </div>
          </div>
        </section>

        <section class="tia-fieldset tia-prompt-pane-fieldset">
          <div class="tia-fieldset-title">
            <span style="display:inline-flex;align-items:center;gap:5px;">
              ${winccIcon('compile', 13)}
              <span>AI Engineering Analysis &amp; Output</span>
            </span>
            ${outputBadge}
          </div>

          <div style="display:flex;flex-direction:column;flex:1;min-height:0;">
            ${renderOutputBodyHtml()}
          </div>
        </section>
      </div>
    </div>
  `;

  // Wire Agent Settings tab
  const agentTab = pane.querySelector('#builderAgentSettingsTab');
  const openAgent = () => ctx?.openAgentSettings?.();
  agentTab?.addEventListener('click', openAgent);
  agentTab?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openAgent();
    }
  });

  // Wire textarea live state without full re-render
  const reqEl = pane.querySelector('#builderReqText');
  const charBadge = pane.querySelector('#builderCharCount');
  reqEl?.addEventListener('input', (e) => {
    promptUi.promptText = e.target.value;
    if (charBadge) charBadge.textContent = `${promptUi.promptText.length} chars`;
  });
  reqEl?.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !promptUi.analyzing) {
      e.preventDefault();
      void runAiAnalysis(pane, ctx);
    }
  });

  // Wire Clear button
  pane.querySelector('#builderClearPromptBtn')?.addEventListener('click', () => {
    promptUi.promptText = '';
    promptUi.error = null;
    promptUi.result = null;
    renderBuilder(pane, ctx);
    pane.querySelector('#builderReqText')?.focus();
  });

  // Wire Send Configuration (AI) button
  pane.querySelector('#builderAiSendConfigBtn')?.addEventListener('click', () => {
    void runAiAnalysis(pane, ctx);
  });

  // Wire error recovery Agent Settings button
  pane.querySelector('#builderAiErrSettingsBtn')?.addEventListener('click', openAgent);

  // Wire per-device Configure buttons
  pane.querySelectorAll('[data-cfg-device]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openAnalyzedDevice(btn.getAttribute('data-cfg-device'), ctx);
    });
  });

  // Wire post-analysis action buttons
  const openSubAssign = () => {
    const res = promptUi.result;
    if (res?.project) {
      window.__mergeActiveAiProject = res.project;
    }
    if (typeof window.__winccShell?.openSubScadaAssign === 'function') {
      window.__winccShell.openSubScadaAssign();
    } else {
      ctx?.setView?.('sub-scada-assign');
    }
  };
  pane.querySelector('#builderAssignSubScadaBtn')?.addEventListener('click', openSubAssign);
  pane.querySelector('#builderBannerAssignSubBtn')?.addEventListener('click', openSubAssign);
  pane.querySelector('#builderCfgFirstDevBtn')?.addEventListener('click', () => {
    const firstId = promptUi.result?.devices?.[0]?.id || null;
    if (firstId) openAnalyzedDevice(firstId, ctx);
  });
  pane.querySelector('#builderOpenCommBtn')?.addEventListener('click', () => {
    openAnalyzedComm(ctx);
  });
}
