// Automation Engineer & Admin Audited Live Popup Faceplate Configurator Modal.
// Matches ISA-101 / IEC 62443 Design Studio Faceplate Configurator:
//   - Left column: Device Profile starter template selector, Optional Device Image upload,
//     Offline Safety Toggle, Dynamic Readback KPI rows, Dynamic Control Slots (Command Buttons
//     & Setpoints with Editable Label, Target Tag, Data Type, Write Value / Min-Max & Scaling,
//     Write Mode, Confirm/Role).
//   - Right column: Real-time Live Popup Preview with [Operator | Admin] role toggle.

import {
  FACEPLATE_DATA_TYPES,
  FACEPLATE_PROFILES,
  FACEPLATE_PROFILE_IDS,
  FACEPLATE_SLOT_STYLES,
  MAX_FACEPLATE_KPIS,
  MAX_FACEPLATE_SLOTS,
  coerceFaceplateSlotWriteValue,
  createDynamicCommandSlot,
  createDynamicKpiRow,
  createDynamicSetpointSlot,
  normalizeFaceplateConfig,
} from '../domain/faceplateModel.js';
import { escHtml } from './store.js';

const SLOT_STYLE_LABELS = Object.freeze({
  run: 'Run · Green',
  stop: 'Stop · Red',
  reset: 'Reset · Amber',
  neutral: 'Neutral · Slate',
});

export const DEFAULT_DEVICE_SVG_ILLUSTRATION = `
<svg viewBox="0 0 220 92" width="180" height="75" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <rect x="26" y="10" width="54" height="72" rx="4" fill="#E2E8F0" stroke="#475569" stroke-width="2"/>
  <rect x="34" y="18" width="38" height="18" rx="2" fill="#0F172A" stroke="#334155" stroke-width="1.5"/>
  <text x="53" y="30" text-anchor="middle" fill="#38BDF8" font-family="monospace" font-size="9" font-weight="700">42.5Hz</text>
  <rect x="36" y="42" width="14" height="8" rx="1.5" fill="#16A34A"/>
  <rect x="55" y="42" width="14" height="8" rx="1.5" fill="#DC2626"/>
  <line x1="34" y1="60" x2="72" y2="60" stroke="#94A3B8" stroke-width="2"/>
  <line x1="34" y1="66" x2="72" y2="66" stroke="#94A3B8" stroke-width="2"/>
  <line x1="34" y1="72" x2="72" y2="72" stroke="#94A3B8" stroke-width="2"/>
  <path d="M80 54 H104" stroke="#64748B" stroke-width="3" stroke-dasharray="4 3"/>
  <circle cx="132" cy="52" r="24" fill="#CBD5E1" stroke="#334155" stroke-width="2"/>
  <circle cx="132" cy="52" r="10" fill="#94A3B8" stroke="#334155" stroke-width="1.5"/>
  <rect x="124" y="18" width="16" height="14" rx="2" fill="#CBD5E1" stroke="#334155" stroke-width="2"/>
  <rect x="152" y="36" width="40" height="32" rx="4" fill="#94A3B8" stroke="#334155" stroke-width="2"/>
  <line x1="158" y1="42" x2="186" y2="42" stroke="#475569" stroke-width="1.5"/>
  <line x1="158" y1="48" x2="186" y2="48" stroke="#475569" stroke-width="1.5"/>
  <line x1="158" y1="54" x2="186" y2="54" stroke="#475569" stroke-width="1.5"/>
  <line x1="158" y1="60" x2="186" y2="60" stroke="#475569" stroke-width="1.5"/>
  <rect x="112" y="76" width="76" height="6" rx="2" fill="#475569"/>
</svg>`;

function compressImageFileToDataUrl(file, maxDim = 520) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type || !/^image\/(png|jpeg|jpg|webp|gif)$/i.test(file.type)) {
      reject(new Error('Please select a PNG, JPG, WebP, or GIF image file.'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.onload = () => {
      const rawUrl = String(reader.result || '');
      if (rawUrl.length <= 160_000) {
        resolve(rawUrl);
        return;
      }
      const img = new Image();
      img.onerror = () => resolve(rawUrl.slice(0, 440_000));
      img.onload = () => {
        try {
          const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
          const w = Math.max(1, Math.round((img.width || maxDim) * scale));
          const h = Math.max(1, Math.round((img.height || maxDim) * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          const out = canvas.toDataURL('image/jpeg', 0.84);
          resolve(out);
        } catch {
          resolve(rawUrl);
        }
      };
      img.src = rawUrl;
    };
    reader.readAsDataURL(file);
  });
}

function buildTagOptionList(modelTags = [], projectTags = [], currentTagKey = '') {
  const seen = new Set();
  const options = [];
  const push = (tagName, meta = '') => {
    const clean = String(tagName || '').trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    options.push({ tag: clean, label: meta ? `${clean} (${meta})` : clean });
  };
  if (currentTagKey) push(currentTagKey);
  for (const t of modelTags) {
    const name = t?.tag || t?.tagKey || t?.name;
    const acc = t?.access ? String(t.access).toUpperCase() : '';
    const dt = t?.dataType ? String(t.dataType).toUpperCase() : '';
    push(name, [acc, dt].filter(Boolean).join(' · '));
  }
  for (const t of projectTags) {
    const name = t?.tag || t?.tagKey || t?.name;
    const acc = t?.access ? String(t.access).toUpperCase() : '';
    const dt = t?.dataType || t?.type ? String(t.dataType || t.type).toUpperCase() : '';
    push(name, [acc, dt].filter(Boolean).join(' · '));
  }
  return options;
}

/**
 * Open the Automation Engineer / Admin Faceplate Configurator modal.
 *
 * @param {{
 *   node: Record<string, any>,
 *   model?: Record<string, any> | null,
 *   projectTags?: Array<any>,
 *   isRuntimeAdminEdit?: boolean,
 *   actor?: string,
 *   role?: string,
 *   onSave: (normalizedConfig: Record<string, any>, meta: { auditSummary: string }) => Promise<void> | void,
 *   onClose?: () => void,
 * }} options
 */
export function openFaceplateConfiguratorModal({
  node,
  model = null,
  projectTags = [],
  isRuntimeAdminEdit = false,
  actor = 'engineer',
  role = 'engineer',
  onSave,
  onClose,
} = {}) {
  if (!node) return null;

  const nodeLabel = String(node.label || node.name || node.nodeId || 'Component').trim();
  const modelDevices = Array.isArray(model?.devices) ? model.devices : [];
  const modelTags = Array.isArray(model?.tags) ? model.tags : [];
  const allTagOptions = buildTagOptionList(modelTags, projectTags);
  const writableTagOptions = buildTagOptionList(
    modelTags.filter((t) => t.writeEnabled !== false && String(t.access || '').toLowerCase() !== 'read'),
    projectTags.filter((t) => t.writeEnabled === true || ['write', 'read-write', 'rw'].includes(String(t.access || '').toLowerCase()))
  );
  const slotTagOptions = writableTagOptions.length > 0 ? writableTagOptions : allTagOptions;

  let draft = normalizeFaceplateConfig(
    node.styleOverrides?.faceplateConfig || model?.faceplateConfig || null,
    { node, devices: modelDevices, tags: modelTags }
  );
  let previewRole = 'admin';
  let saving = false;
  let errorMsg = '';

  const backdrop = document.createElement('div');
  backdrop.className = 'ds-modal-backdrop ds-fpc-backdrop';

  const close = () => {
    backdrop.remove();
    document.removeEventListener('keydown', onEsc, true);
    onClose?.();
  };

  const onEsc = (ev) => {
    if (ev.key === 'Escape') {
      ev.stopPropagation();
      close();
    }
  };
  document.addEventListener('keydown', onEsc, true);

  function renderPreviewCardHtml() {
    const isAdminPrev = previewRole === 'admin';
    const profileDef = FACEPLATE_PROFILES[draft.profile] || FACEPLATE_PROFILES.vfd;
    const allSlots = Array.isArray(draft.slots) ? draft.slots : [];
    const cmdSlots = allSlots.filter((s) => s.kind === 'command');
    const spSlots = allSlots.filter((s) => s.kind === 'setpoint');
    const visibleSpSlots = spSlots.filter((s) => isAdminPrev || s.operatorAccess === 'write');
    const opReadonlySps = !isAdminPrev ? spSlots.filter((s) => s.operatorAccess === 'readonly') : [];
    const showKpis = isAdminPrev || draft.showOperatorKpis !== false;

    const sampleKpiVal = (kpi, idx) => {
      if (kpi.kind === 'status') return 'NO FAULT';
      if (kpi.kind === 'freq') return `42.5 ${kpi.unit || 'Hz'}`.trim();
      if (kpi.kind === 'speed') return `1450 ${kpi.unit || 'RPM'}`.trim();
      if (kpi.kind === 'current') return `14.8 ${kpi.unit || 'A'}`.trim();
      if (kpi.kind === 'position') return `65.0 ${kpi.unit || '%'}`.trim();
      return idx === 0 ? `42.5 ${kpi.unit || ''}`.trim() : `14.8 ${kpi.unit || ''}`.trim();
    };

    const previewKpis = showKpis ? (Array.isArray(draft.kpis) ? draft.kpis : []) : [];
    const hasKpiTiles = previewKpis.length > 0 || opReadonlySps.length > 0;

    return `
      <div class="ds-fpc-preview-card">
        <div class="ds-fpc-prev-head">
          <div class="ds-fpc-prev-title-wrap">
            <strong>${escHtml(nodeLabel)}</strong>
            <span class="ds-fp-pill online"><span class="ds-fp-dot online"></span>ONLINE</span>
            <span class="ds-fp-pill online">RUNNING</span>
            <span class="ds-fp-pill ${isAdminPrev ? 'rw' : 'readonly-role'}">${isAdminPrev ? 'ADMIN' : 'OPERATOR'}</span>
          </div>
          <div class="ds-fpc-prev-head-btns">
            ${isAdminPrev ? '<span class="ds-fpc-mini-btn">✎ Edit</span>' : ''}
            <span class="ds-fpc-mini-x">×</span>
          </div>
        </div>
        ${isAdminPrev ? `
          <div class="ds-fpc-prev-tabs">
            <span class="active">Control</span>
            <span>Diagnostics &amp; Tags</span>
            <span>Audit Log</span>
          </div>
        ` : ''}
        <div class="ds-fpc-prev-body">
          ${hasKpiTiles ? `
            <div class="ds-fpc-prev-kpis">
              ${previewKpis.map((kpi, idx) => {
                const okCls = kpi.kind === 'status' ? ' is-ok' : '';
                return `
                  <div class="ds-fpc-prev-kpi">
                    <span class="k">${escHtml(kpi.label || `KPI ${idx + 1}`)}</span>
                    <span class="v${okCls}">${escHtml(sampleKpiVal(kpi, idx))}</span>
                  </div>
                `;
              }).join('')}
              ${opReadonlySps.map((sp) => `
                <div class="ds-fpc-prev-kpi">
                  <span class="k">${escHtml(sp.label || 'SETPOINT')} 🔒</span>
                  <span class="v">${escHtml(sp.writeValue || '42.5')} ${escHtml(sp.unit || '')}</span>
                </div>
              `).join('')}
            </div>
          ` : ''}
          ${draft.showImage ? `
            <div class="ds-fpc-prev-img-box">
              ${draft.imageDataUrl
                ? `<img src="${escHtml(draft.imageDataUrl)}" alt="${escHtml(nodeLabel)}" class="ds-fpc-prev-img" />`
                : DEFAULT_DEVICE_SVG_ILLUSTRATION}
              <div class="ds-fpc-prev-img-cap">${escHtml(draft.imageCaption || `${nodeLabel} · ${profileDef.label}`)}</div>
            </div>
          ` : ''}
          ${visibleSpSlots.length > 0 ? `
            <div class="ds-fpc-prev-sp-stack">
              ${visibleSpSlots.map((spSlot) => `
                <div class="ds-fpc-prev-sp-box">
                  <div class="ds-fpc-prev-sp-head">
                    <span>${escHtml(spSlot.label || 'SETPOINT')}</span>
                    <span class="ds-fp-pill rw">${isAdminPrev ? 'ADMIN WRITE' : 'CLAMPED'}</span>
                  </div>
                  <div class="ds-fpc-prev-sp-row">
                    <div class="ds-fpc-prev-sp-in">${escHtml(spSlot.writeValue || '42.5')} <span>${escHtml(spSlot.unit || '')}</span></div>
                    <span class="ds-fpc-prev-sp-btn">Apply</span>
                  </div>
                  <div class="ds-fpc-prev-sp-meta">Range ${escHtml(spSlot.min)}–${escHtml(spSlot.max)} ${escHtml(spSlot.unit || '')} · ${escHtml(spSlot.dataType)}</div>
                </div>
              `).join('')}
            </div>
          ` : ''}
          ${cmdSlots.length > 0 ? `
            <div class="ds-fpc-prev-btns">
              ${cmdSlots.map((slot) => `
                <span class="ds-fpc-prev-cmd is-${escHtml(slot.style || 'neutral')}">${escHtml(slot.label || slot.slotId)}</span>
              `).join('')}
            </div>
          ` : (visibleSpSlots.length === 0 ? `
            <div class="ds-fpc-prev-ro-note">Monitor-Only (No command buttons or setpoints)</div>
          ` : '')}
        </div>
        <div class="ds-fpc-prev-foot">
          ${isAdminPrev
            ? '<span>Dynamic KPIs, Command Buttons &amp; Setpoints · Audited runtime</span>'
            : '<span>Device Online · Ready for operator command</span>'}
        </div>
      </div>
    `;
  }

  function refreshPreviewOnly() {
    const host = backdrop.querySelector('#dsFpcPreviewHost');
    if (host) {
      host.innerHTML = renderPreviewCardHtml();
    }
    backdrop.querySelectorAll('[data-fpc-prev-role]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.fpcPrevRole === previewRole);
    });
  }

  function renderTagSelect(options, selectedVal, attrs) {
    const list = [...options];
    if (selectedVal && !list.some((o) => o.tag === selectedVal)) {
      list.unshift({ tag: selectedVal, label: selectedVal });
    }
    return `
      <select class="ds-select sm ds-fpc-select" ${attrs}>
        <option value="">— Select tag —</option>
        ${list.map((o) => `<option value="${escHtml(o.tag)}"${o.tag === selectedVal ? ' selected' : ''}>${escHtml(o.label)}</option>`).join('')}
      </select>
    `;
  }

  function renderDataTypeSelect(selectedDt, attrs) {
    return `
      <select class="ds-select sm ds-fpc-dt-sel" ${attrs}>
        ${FACEPLATE_DATA_TYPES.map((dt) => `<option value="${escHtml(dt)}"${dt === selectedDt ? ' selected' : ''}>${escHtml(dt)}</option>`).join('')}
      </select>
    `;
  }

  function renderSlotStyleSelect(selectedStyle, idx) {
    const current = FACEPLATE_SLOT_STYLES.includes(selectedStyle) ? selectedStyle : 'neutral';
    return `
      <select class="ds-select sm ds-fpc-style-sel" data-fpc-slot-field="style" data-idx="${idx}" aria-label="Button style">
        ${FACEPLATE_SLOT_STYLES.map((st) => `<option value="${escHtml(st)}"${st === current ? ' selected' : ''}>${escHtml(SLOT_STYLE_LABELS[st] || st)}</option>`).join('')}
      </select>
    `;
  }

  function render() {
    const profileDef = FACEPLATE_PROFILES[draft.profile] || FACEPLATE_PROFILES.vfd;
    const modeBadge = isRuntimeAdminEdit
      ? '<span class="ds-fpc-badge is-runtime">ADMIN RUNTIME · AUDITED EDIT</span>'
      : '<span class="ds-fpc-badge is-design">DESIGN STUDIO · EDIT MODE</span>';
    const kpis = Array.isArray(draft.kpis) ? draft.kpis : [];
    const slots = Array.isArray(draft.slots) ? draft.slots : [];
    const kpiLimitReached = kpis.length >= MAX_FACEPLATE_KPIS;
    const slotLimitReached = slots.length >= MAX_FACEPLATE_SLOTS;

    backdrop.innerHTML = `
      <div class="ds-modal ds-fpc-modal" role="dialog" aria-modal="true" aria-label="Faceplate Configurator for ${escHtml(nodeLabel)}">
        <div class="ds-fpc-header">
          <div class="ds-fpc-header-left">
            <span class="ds-fpc-title-icon">⚙</span>
            <span class="ds-fpc-title">Faceplate Configurator — ${escHtml(nodeLabel)}</span>
            ${modeBadge}
            <span class="ds-fpc-badge is-profile">${escHtml(profileDef.shortLabel)}</span>
          </div>
          <button type="button" class="ds-fpc-close-btn" id="dsFpcCloseBtn" aria-label="Close">×</button>
        </div>

        ${errorMsg ? `<div class="ds-fpc-error-bar" role="alert">${escHtml(errorMsg)}</div>` : ''}

        <div class="ds-fpc-body">
          <div class="ds-fpc-left">
            <section class="ds-fpc-sec">
              <div class="ds-fpc-sec-title">FACEPLATE PROFILE &amp; DISPLAY</div>
              <div class="ds-fpc-profile-grid">
                <div class="ds-field">
                  <label class="ds-label">Device Profile (Starter Template)</label>
                  <select class="ds-select sm" id="dsFpcProfileSel" ${isRuntimeAdminEdit ? 'disabled title="Starter profile template is locked in Runtime — add, edit, or delete KPIs and control slots below"' : ''}>
                    ${FACEPLATE_PROFILE_IDS.map((pid) => {
                      const p = FACEPLATE_PROFILES[pid];
                      return `<option value="${escHtml(pid)}"${pid === draft.profile ? ' selected' : ''}>${escHtml(p.label)}</option>`;
                    }).join('')}
                  </select>
                </div>
                <div class="ds-field">
                  <label class="ds-label">Image Caption (Optional)</label>
                  <input type="text" class="ds-input sm" id="dsFpcImgCaption" value="${escHtml(draft.imageCaption || '')}" placeholder="e.g. Water Intake Pump P-102" />
                </div>
              </div>

              <div class="ds-fpc-toggle-row">
                <label class="ds-fpc-switch-label">
                  <input type="checkbox" id="dsFpcShowImage"${draft.showImage ? ' checked' : ''} />
                  <span>Show Device Image in Middle (Optional)</span>
                </label>
                <div class="ds-fpc-img-controls" style="${draft.showImage ? '' : 'opacity:0.45;pointer-events:none;'}">
                  <div class="ds-fpc-thumb">
                    ${draft.imageDataUrl
                      ? `<img src="${escHtml(draft.imageDataUrl)}" alt="Preview" />`
                      : '<span>Default Icon</span>'}
                  </div>
                  <input type="file" id="dsFpcImageFile" accept="image/png,image/jpeg,image/webp,image/gif" style="display:none;" />
                  <button type="button" class="ds-btn xs" id="dsFpcUploadImgBtn">Upload Image</button>
                  ${draft.imageDataUrl ? '<button type="button" class="ds-btn xs danger" id="dsFpcRemoveImgBtn">Remove</button>' : ''}
                </div>
              </div>

              <div class="ds-fpc-toggle-checks">
                <label class="ds-fpc-switch-label">
                  <input type="checkbox" id="dsFpcDisableOffline"${draft.disableWhenOffline !== false ? ' checked' : ''} />
                  <span>Disable Commands When Offline (Safety Interlock)</span>
                </label>
                <label class="ds-fpc-switch-label">
                  <input type="checkbox" id="dsFpcShowOpKpis"${draft.showOperatorKpis !== false ? ' checked' : ''} />
                  <span>Show Read-Only Live KPIs to Operator</span>
                </label>
              </div>
            </section>

            <section class="ds-fpc-sec">
              <div class="ds-fpc-sec-head">
                <div class="ds-fpc-sec-title">LIVE PROCESS FEEDBACK (READBACK KPIS)</div>
                <div class="ds-fpc-sec-actions">
                  <button type="button" class="ds-btn xs primary" id="dsFpcAddKpiBtn"${kpiLimitReached ? ' disabled title="Maximum KPI limit reached"' : ''}>+ Add KPI</button>
                </div>
              </div>
              ${kpis.length === 0 ? `
                <div class="ds-fpc-empty-slots">No KPI rows configured. Click "+ Add KPI" to add live readback feedback.</div>
              ` : `
                <div class="ds-fpc-table-wrap">
                  <table class="ds-fpc-table">
                    <thead>
                      <tr>
                        <th>KPI Label</th>
                        <th>PLC / Device Tag</th>
                        <th>Data Type</th>
                        <th>Scale</th>
                        <th>Unit</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      ${kpis.map((kpi, idx) => `
                        <tr>
                          <td><input type="text" class="ds-input sm" data-fpc-kpi-field="label" data-idx="${idx}" value="${escHtml(kpi.label)}" /></td>
                          <td>${renderTagSelect(allTagOptions, kpi.tagKey, `data-fpc-kpi-field="tagKey" data-idx="${idx}"`)}</td>
                          <td>${renderDataTypeSelect(kpi.dataType, `data-fpc-kpi-field="dataType" data-idx="${idx}"`)}</td>
                          <td><input type="number" step="any" class="ds-input sm ds-fpc-num-in" data-fpc-kpi-field="scale" data-idx="${idx}" value="${escHtml(kpi.scale)}" /></td>
                          <td><input type="text" class="ds-input sm ds-fpc-unit-in" data-fpc-kpi-field="unit" data-idx="${idx}" value="${escHtml(kpi.unit || '')}" placeholder="Hz" /></td>
                          <td>
                            <button type="button" class="ds-btn xs danger ds-fpc-del-btn" data-fpc-del-kpi="${idx}" title="Delete KPI row" aria-label="Delete KPI row">×</button>
                          </td>
                        </tr>
                      `).join('')}
                    </tbody>
                  </table>
                </div>
              `}
            </section>

            <section class="ds-fpc-sec">
              <div class="ds-fpc-sec-head">
                <div class="ds-fpc-sec-title">CONTROL SLOTS (COMMANDS &amp; SETPOINTS)</div>
                <div class="ds-fpc-sec-actions">
                  <button type="button" class="ds-btn xs primary" id="dsFpcAddCmdBtn"${slotLimitReached ? ' disabled title="Maximum control slot limit reached"' : ''}>+ Add Button</button>
                  <button type="button" class="ds-btn xs primary" id="dsFpcAddSpBtn"${slotLimitReached ? ' disabled title="Maximum control slot limit reached"' : ''}>+ Add Setpoint</button>
                </div>
              </div>
              ${slots.length === 0 ? `
                <div class="ds-fpc-empty-slots">No command buttons or setpoints configured. Click "+ Add Button" or "+ Add Setpoint" above.</div>
              ` : `
                <div class="ds-fpc-table-wrap">
                  <table class="ds-fpc-table">
                    <thead>
                      <tr>
                        <th>Slot / Style</th>
                        <th>Label</th>
                        <th>Target Tag</th>
                        <th>Data Type</th>
                        <th>Write Value / Range</th>
                        <th>Mode</th>
                        <th>Safety / Access</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      ${slots.map((slot, idx) => {
                        const isSp = slot.kind === 'setpoint';
                        return `
                          <tr data-fpc-slot-row="${idx}">
                            <td>
                              ${isSp
                                ? '<span class="ds-fpc-slot-id is-setpoint">SETPOINT</span>'
                                : renderSlotStyleSelect(slot.style, idx)}
                            </td>
                            <td>
                              <input type="text" class="ds-input sm ds-fpc-lbl-in" data-fpc-slot-field="label" data-idx="${idx}" value="${escHtml(slot.label)}" maxlength="32" />
                            </td>
                            <td>
                              ${renderTagSelect(slotTagOptions, slot.tagKey, `data-fpc-slot-field="tagKey" data-idx="${idx}"`)}
                            </td>
                            <td>
                              ${renderDataTypeSelect(slot.dataType, `data-fpc-slot-field="dataType" data-idx="${idx}"`)}
                            </td>
                            <td>
                              ${isSp ? `
                                <div class="ds-fpc-sp-range-grid">
                                  <input type="number" step="any" class="ds-input sm" data-fpc-slot-field="min" data-idx="${idx}" value="${escHtml(slot.min)}" title="Engineering Min" placeholder="Min" />
                                  <span>–</span>
                                  <input type="number" step="any" class="ds-input sm" data-fpc-slot-field="max" data-idx="${idx}" value="${escHtml(slot.max)}" title="Engineering Max" placeholder="Max" />
                                  <input type="text" class="ds-input sm ds-fpc-unit-in" data-fpc-slot-field="unit" data-idx="${idx}" value="${escHtml(slot.unit || '')}" title="Unit" placeholder="Hz" />
                                </div>
                                <label class="ds-fpc-scale-chk">
                                  <input type="checkbox" data-fpc-slot-field="useScaling" data-idx="${idx}"${slot.useScaling ? ' checked' : ''} />
                                  <span>Scale raw</span>
                                  ${slot.useScaling ? `
                                    <input type="number" step="any" class="ds-input sm ds-fpc-raw-in" data-fpc-slot-field="rawMin" data-idx="${idx}" value="${escHtml(slot.rawMin)}" title="Raw Min" />
                                    <span>..</span>
                                    <input type="number" step="any" class="ds-input sm ds-fpc-raw-in" data-fpc-slot-field="rawMax" data-idx="${idx}" value="${escHtml(slot.rawMax)}" title="Raw Max" />
                                  ` : ''}
                                </label>
                              ` : `
                                <input type="text" class="ds-input sm ds-fpc-val-in" data-fpc-slot-field="writeValue" data-idx="${idx}" value="${escHtml(slot.writeValue)}" placeholder="e.g. 1 or 0x047F" />
                                ${slot.writeMode === 'pulse' ? `
                                  <div class="ds-fpc-pulse-sub">
                                    <span>Rel:</span>
                                    <input type="text" class="ds-input sm" data-fpc-slot-field="releaseValue" data-idx="${idx}" value="${escHtml(slot.releaseValue ?? '0')}" title="Value written after pulse expires" />
                                    <input type="number" min="100" max="10000" step="50" class="ds-input sm" data-fpc-slot-field="pulseMs" data-idx="${idx}" value="${escHtml(slot.pulseMs ?? 500)}" title="Pulse duration (ms)" />
                                    <span>ms</span>
                                  </div>
                                ` : ''}
                              `}
                            </td>
                            <td>
                              ${isSp ? `
                                <span class="ds-fp-mono-badge">Setpoint</span>
                              ` : `
                                <select class="ds-select sm ds-fpc-mode-sel" data-fpc-slot-field="writeMode" data-idx="${idx}">
                                  <option value="direct"${slot.writeMode === 'direct' ? ' selected' : ''}>Direct</option>
                                  <option value="pulse"${slot.writeMode === 'pulse' ? ' selected' : ''}>Pulse</option>
                                </select>
                              `}
                            </td>
                            <td>
                              ${isSp ? `
                                <select class="ds-select sm ds-fpc-op-sel" data-fpc-slot-field="operatorAccess" data-idx="${idx}" title="Operator access for Setpoint">
                                  <option value="readonly"${slot.operatorAccess === 'readonly' ? ' selected' : ''}>Admin Only (Op RO)</option>
                                  <option value="hidden"${slot.operatorAccess === 'hidden' ? ' selected' : ''}>Admin Only (Hide)</option>
                                  <option value="write"${slot.operatorAccess === 'write' ? ' selected' : ''}>Admin + Operator</option>
                                </select>
                              ` : `
                                <label class="ds-fpc-confirm-chk" title="Require confirmation click before writing">
                                  <input type="checkbox" data-fpc-slot-field="confirmRequired" data-idx="${idx}"${slot.confirmRequired ? ' checked' : ''} />
                                  <span>Confirm</span>
                                </label>
                              `}
                            </td>
                            <td>
                              <button type="button" class="ds-btn xs danger ds-fpc-del-btn" data-fpc-del-slot="${idx}" title="Delete slot" aria-label="Delete slot">×</button>
                            </td>
                          </tr>
                        `;
                      }).join('')}
                    </tbody>
                  </table>
                </div>
              `}
            </section>
          </div>

          <div class="ds-fpc-right">
            <div class="ds-fpc-prev-bar">
              <span class="ds-fpc-sec-title" style="margin:0;">LIVE POPUP PREVIEW</span>
              <div class="ds-seg">
                <button type="button" class="ds-seg-btn${previewRole === 'operator' ? ' active' : ''}" data-fpc-prev-role="operator">Operator</button>
                <button type="button" class="ds-seg-btn${previewRole === 'admin' ? ' active' : ''}" data-fpc-prev-role="admin">Admin</button>
              </div>
            </div>
            <div id="dsFpcPreviewHost">${renderPreviewCardHtml()}</div>
          </div>
        </div>

        <div class="ds-fpc-footer">
          <span class="ds-fpc-foot-note">
            ${isRuntimeAdminEdit
              ? `Audited Admin edit by ${escHtml(actor)} (${escHtml(role)}) · Dynamic KPIs, Command Buttons &amp; Setpoints · Audited runtime.`
              : 'Dynamic KPIs, Command Buttons &amp; Setpoints · Audited runtime · Deploys to Live Monitor, Go/Run &amp; .exe.'}
          </span>
          <div class="ds-fpc-foot-actions">
            <button type="button" class="ds-btn sm" id="dsFpcCancelBtn" ${saving ? 'disabled' : ''}>Cancel</button>
            <button type="button" class="ds-btn sm primary" id="dsFpcSaveBtn" ${saving ? 'disabled' : ''}>${saving ? 'Saving…' : 'Save Faceplate'}</button>
          </div>
        </div>
      </div>
    `;

    bindEvents();
  }

  function bindEvents() {
    backdrop.querySelector('#dsFpcCloseBtn')?.addEventListener('click', close);
    backdrop.querySelector('#dsFpcCancelBtn')?.addEventListener('click', close);

    backdrop.querySelector('#dsFpcProfileSel')?.addEventListener('change', (ev) => {
      const nextProfile = ev.target.value;
      draft = normalizeFaceplateConfig(
        {
          ...draft,
          profile: nextProfile,
          slots: undefined,
          kpis: undefined,
        },
        { node, devices: modelDevices, tags: modelTags }
      );
      errorMsg = '';
      render();
    });

    backdrop.querySelector('#dsFpcShowImage')?.addEventListener('change', (ev) => {
      draft.showImage = Boolean(ev.target.checked);
      render();
    });

    backdrop.querySelector('#dsFpcImgCaption')?.addEventListener('input', (ev) => {
      draft.imageCaption = ev.target.value;
      refreshPreviewOnly();
    });

    backdrop.querySelector('#dsFpcDisableOffline')?.addEventListener('change', (ev) => {
      draft.disableWhenOffline = Boolean(ev.target.checked);
    });

    backdrop.querySelector('#dsFpcShowOpKpis')?.addEventListener('change', (ev) => {
      draft.showOperatorKpis = Boolean(ev.target.checked);
      refreshPreviewOnly();
    });

    const fileInput = backdrop.querySelector('#dsFpcImageFile');
    backdrop.querySelector('#dsFpcUploadImgBtn')?.addEventListener('click', () => {
      fileInput?.click();
    });
    fileInput?.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      try {
        draft.imageDataUrl = await compressImageFileToDataUrl(file);
        draft.showImage = true;
        errorMsg = '';
        render();
      } catch (err) {
        errorMsg = err.message || 'Image upload failed.';
        render();
      }
    });

    backdrop.querySelector('#dsFpcRemoveImgBtn')?.addEventListener('click', () => {
      draft.imageDataUrl = '';
      render();
    });

    backdrop.querySelectorAll('[data-fpc-prev-role]').forEach((btn) => {
      btn.addEventListener('click', () => {
        previewRole = btn.dataset.fpcPrevRole === 'operator' ? 'operator' : 'admin';
        refreshPreviewOnly();
      });
    });

    backdrop.querySelector('#dsFpcAddKpiBtn')?.addEventListener('click', () => {
      const current = Array.isArray(draft.kpis) ? draft.kpis : [];
      if (current.length >= MAX_FACEPLATE_KPIS) return;
      draft.kpis = [...current, createDynamicKpiRow(current)];
      errorMsg = '';
      render();
    });

    backdrop.querySelectorAll('[data-fpc-del-kpi]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.fpcDelKpi);
        const current = Array.isArray(draft.kpis) ? draft.kpis : [];
        if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) return;
        draft.kpis = current.filter((_, i) => i !== idx);
        errorMsg = '';
        render();
      });
    });

    backdrop.querySelector('#dsFpcAddCmdBtn')?.addEventListener('click', () => {
      const current = Array.isArray(draft.slots) ? draft.slots : [];
      if (current.length >= MAX_FACEPLATE_SLOTS) return;
      draft.slots = [...current, createDynamicCommandSlot(current)];
      errorMsg = '';
      render();
    });

    backdrop.querySelector('#dsFpcAddSpBtn')?.addEventListener('click', () => {
      const current = Array.isArray(draft.slots) ? draft.slots : [];
      if (current.length >= MAX_FACEPLATE_SLOTS) return;
      draft.slots = [...current, createDynamicSetpointSlot(current)];
      errorMsg = '';
      render();
    });

    backdrop.querySelectorAll('[data-fpc-del-slot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.fpcDelSlot);
        const current = Array.isArray(draft.slots) ? draft.slots : [];
        if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) return;
        draft.slots = current.filter((_, i) => i !== idx);
        errorMsg = '';
        render();
      });
    });

    backdrop.querySelectorAll('[data-fpc-kpi-field]').forEach((el) => {
      const handler = () => {
        const idx = Number(el.dataset.idx);
        const field = el.dataset.fpcKpiField;
        const kpi = draft.kpis?.[idx];
        if (!kpi) return;
        kpi[field] = field === 'scale' ? (Number(el.value) || 1) : el.value;
        refreshPreviewOnly();
      };
      el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', handler);
    });

    backdrop.querySelectorAll('[data-fpc-slot-field]').forEach((el) => {
      const field = el.dataset.fpcSlotField;
      const idx = Number(el.dataset.idx);
      const isStructural = field === 'writeMode' || field === 'useScaling' || field === 'operatorAccess';
      const evt = (el.type === 'checkbox' || el.tagName === 'SELECT') ? 'change' : 'input';
      el.addEventListener(evt, () => {
        const slot = draft.slots?.[idx];
        if (!slot) return;
        if (el.type === 'checkbox') {
          slot[field] = Boolean(el.checked);
        } else if (field === 'min' || field === 'max' || field === 'rawMin' || field === 'rawMax' || field === 'pulseMs') {
          slot[field] = Number(el.value);
        } else {
          slot[field] = el.value;
        }
        if (isStructural) {
          render();
        } else {
          refreshPreviewOnly();
        }
      });
    });

    backdrop.querySelector('#dsFpcSaveBtn')?.addEventListener('click', async () => {
      if (saving) return;
      errorMsg = '';
      const exactKpis = Array.isArray(draft.kpis) ? draft.kpis : [];
      const exactSlots = Array.isArray(draft.slots) ? draft.slots : [];

      // Validate all command slot writeValues against their chosen dataType before saving
      for (const slot of exactSlots) {
        if (slot.kind === 'command') {
          const check = coerceFaceplateSlotWriteValue(slot);
          if (!check.ok) {
            errorMsg = `Slot "${slot.label || slot.slotId}": ${check.error}`;
            render();
            return;
          }
          if (slot.writeMode === 'pulse') {
            const relCheck = coerceFaceplateSlotWriteValue(slot, slot.releaseValue);
            if (!relCheck.ok) {
              errorMsg = `Slot "${slot.label || slot.slotId}" release value: ${relCheck.error}`;
              render();
              return;
            }
          }
        } else if (slot.kind === 'setpoint') {
          if (Number(slot.min) > Number(slot.max)) {
            errorMsg = `Slot "${slot.label || slot.slotId}": Min (${slot.min}) cannot exceed Max (${slot.max}).`;
            render();
            return;
          }
        }
      }

      const nowTs = new Date().toISOString();
      const summary = `${isRuntimeAdminEdit ? 'Runtime Admin edit' : 'Design Studio edit'}: profile=${draft.profile}, kpis=${exactKpis.length}, slots=[${exactSlots.map((s) => `${s.label}:${s.dataType}=${s.kind === 'setpoint' ? `${s.min}..${s.max}` : s.writeValue}`).join(', ')}]`;
      const prevAudit = Array.isArray(draft.auditTrail) ? draft.auditTrail : [];
      const finalConfig = normalizeFaceplateConfig(
        {
          ...draft,
          kpis: exactKpis,
          slots: exactSlots,
          updatedAt: nowTs,
          updatedBy: actor || role || 'engineer',
          auditTrail: [
            ...prevAudit,
            {
              ts: nowTs,
              actor: actor || role || 'engineer',
              role: role || 'engineer',
              action: isRuntimeAdminEdit ? 'ADMIN_RUNTIME_EDIT' : 'DESIGN_CONFIG_SAVE',
              summary,
            },
          ],
        },
        { node, devices: modelDevices, tags: modelTags }
      );

      saving = true;
      render();
      try {
        await onSave?.(finalConfig, { auditSummary: summary });
        close();
      } catch (err) {
        saving = false;
        errorMsg = err?.message || 'Failed to save faceplate configuration.';
        render();
      }
    });
  }

  // Isolate canvas pointer/wheel/key events behind modal
  backdrop.addEventListener('pointerdown', (ev) => ev.stopPropagation());
  backdrop.addEventListener('wheel', (ev) => ev.stopPropagation(), { passive: true });
  backdrop.addEventListener('keydown', (ev) => {
    if (ev.target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(ev.target.tagName)) {
      ev.stopPropagation();
    }
  });
  backdrop.addEventListener('click', (ev) => {
    if (ev.target === backdrop && !saving) close();
  });

  render();
  document.body.appendChild(backdrop);

  return { el: backdrop, close };
}
