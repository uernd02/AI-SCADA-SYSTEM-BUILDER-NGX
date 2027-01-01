// Pure Presentation & View-State Layer for P4 Live ISA-18.2 Alarms Module.
// Imports ONLY from ../contracts/hostBridge.js and ./api.js.
// ZERO direct fetch(), ZERO /js/store.js imports, ZERO sibling module coupling.

import {
  bindProjectSelector,
  buildProjectBannerHtml,
  ensureP4LiveShellStyles,
  escHtml,
  formatDateTime,
  formatLiveVal,
  qualityChipClass,
  resolveActiveProject,
  severityChipClass,
  triggerUrlDownload,
} from '../contracts/hostBridge.js';

import {
  ackAlarmEvent,
  buildAlarmEventsExportUrl,
  createAlarmRule,
  deleteAlarmRule,
  getAlarmsSummary,
  getAlarmTags,
  listAlarmEvents,
  listAlarmRules,
  shelveAlarmEvent,
  unshelveAlarmEvent,
  updateAlarmRule,
} from './api.js';

const paneStates = new WeakMap();

const EVENT_STATE_FILTERS = Object.freeze([
  ['active', 'ACTIVE'],
  ['unack', 'UNACK'],
  ['ack', 'ACK'],
  ['shelved', 'SHELVED'],
  ['history', 'ALARM LOG (HISTORY)'],
  ['all', 'ALL'],
]);

const OPERATORS = Object.freeze(['>', '>=', '<', '<=', '==', '!=']);
const SEVERITIES = Object.freeze([
  ['critical', 'CRITICAL'],
  ['high', 'HIGH'],
  ['medium', 'MEDIUM'],
  ['low', 'LOW'],
]);

const SHELVE_OPTIONS = Object.freeze([
  [15, 'Shelve: 15m'],
  [60, 'Shelve: 60m'],
  [240, 'Shelve: 240m'],
  [480, 'Shelve: 480m'],
]);

function isAbortError(err) {
  return err?.name === 'AbortError';
}

function formatCountdown(untilMs) {
  const target = Number(untilMs);
  if (!Number.isFinite(target) || target <= 0) return '';
  const remSec = Math.max(0, Math.ceil((target - Date.now()) / 1000));
  if (remSec === 0) return '0m 00s';
  const hrs = Math.floor(remSec / 3600);
  const mins = Math.floor((remSec % 3600) / 60);
  const secs = remSec % 60;
  if (hrs > 0) {
    return `${hrs}h ${String(mins).padStart(2, '0')}m`;
  }
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

function formatEventStateBadge(ev) {
  const st = String(ev?.state || '').toUpperCase();
  if (st === 'ACTIVE_UNACK') {
    return '<span class="chip crit unack-flash">ACTIVE-UNACK</span>';
  }
  if (st === 'ACTIVE_ACK') {
    return '<span class="chip ack-steady">ACTIVE-ACK</span>';
  }
  if (st === 'SHELVED') {
    const until = Number(ev?.shelvedUntilMs || 0);
    const cd = until > 0 ? formatCountdown(until) : '';
    return `<span class="chip warn">SHELVED${cd ? ` <span class="num" data-shelve-until="${until}">${escHtml(cd)}</span>` : ''}</span>`;
  }
  if (st === 'CLEARED') {
    return '<span class="chip ok">CLEARED</span>';
  }
  return `<span class="chip">${escHtml(st || 'UNKNOWN')}</span>`;
}

function parseFormThreshold(rawStr, operator, tagMeta) {
  const trimmed = String(rawStr ?? '').trim();
  const dt = String(tagMeta?.dataType || '').toLowerCase();
  const ordered = operator === '>' || operator === '>=' || operator === '<' || operator === '<=';

  if (dt === 'boolean' || dt === 'bool') {
    const low = trimmed.toLowerCase();
    if (low === 'true' || low === '1' || low === 'on') return true;
    if (low === 'false' || low === '0' || low === 'off') return false;
    return trimmed;
  }
  if (ordered || dt === 'number' || dt === 'float32' || dt === 'float64' || dt === 'int16' || dt === 'int32' || dt === 'uint16' || dt === 'uint32') {
    const n = Number(trimmed);
    if (trimmed !== '' && Number.isFinite(n)) return n;
  }
  return trimmed;
}

function abortAndClear(st, key) {
  if (st[key]) {
    try { st[key].abort(); } catch { /* ignore */ }
    st[key] = null;
  }
}

function clearTimer(st, key, isInterval = false) {
  if (st[key] !== null && st[key] !== undefined) {
    if (isInterval) clearInterval(st[key]);
    else clearTimeout(st[key]);
    st[key] = null;
  }
}

export function unmountModule(pane) {
  if (!pane) return;
  const st = paneStates.get(pane);
  if (!st) return;

  st.destroyed = true;
  abortAndClear(st, 'pollController');
  abortAndClear(st, 'tagsController');
  abortAndClear(st, 'mutationController');
  clearTimer(st, 'pollTimer', true);
  clearTimer(st, 'countdownTimer', true);
  clearTimer(st, 'searchDebounceTimer', false);
  clearTimer(st, 'ruleSearchDebounceTimer', false);
  clearTimer(st, 'feedbackTimer', false);

  paneStates.delete(pane);
}

function getCurrentAuth(st) {
  const resolved = resolveActiveProject(st.ctx);
  return {
    role: resolved.role || 'operator',
    actor: resolved.actor || resolved.role || 'operator',
    isViewer: (resolved.role || 'operator') === 'viewer',
  };
}

function setFeedback(pane, st, type, message, autoHideMs = 0) {
  if (st.destroyed) return;
  clearTimer(st, 'feedbackTimer', false);
  st.feedback = message ? { type, message } : null;
  renderFeedbackBanner(pane, st);

  if (message && autoHideMs > 0) {
    st.feedbackTimer = setTimeout(() => {
      if (st.destroyed) return;
      st.feedback = null;
      renderFeedbackBanner(pane, st);
    }, autoHideMs);
  }
}

function renderFeedbackBanner(pane, st) {
  const slot = pane.querySelector('[data-p4-alm-feedback]');
  if (!slot) return;
  if (!st.feedback || !st.feedback.message) {
    slot.innerHTML = '';
    return;
  }
  const cls = st.feedback.type === 'ok' ? 'p4-live-ok' : 'p4-live-err';
  slot.innerHTML = `
    <div class="${cls}" style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
      <span>${escHtml(st.feedback.message)}</span>
      <button type="button" class="btn sm" data-p4-alm-fb-close aria-label="Dismiss message" style="height:20px;padding:0 6px;">×</button>
    </div>`;
}

function renderSummarySection(pane, st) {
  const sum = st.summary || {};
  const activeCount = Number(sum.activeCount || 0);
  const unackCount = Number(sum.unackCount || 0);
  const ackCount = Number(sum.ackCount || 0);
  const shelvedCount = Number(sum.shelvedCount || 0);
  const bySev = sum.bySeverity || {};
  const critCount = Number(bySev.critical || 0);
  const highCount = Number(bySev.high || 0);
  const medCount = Number(bySev.medium || 0);
  const lowCount = Number(bySev.low || 0);
  const historyTotal = Number(sum.historyTotal || 0);
  const rulesTotal = Number(sum.rulesTotal || 0);
  const rulesEnabled = Number(sum.rulesEnabled || 0);

  if (sum.projectName && !st.projectNameResolved) {
    st.projectName = sum.projectName;
    st.projectNameResolved = true;
    const titleSpan = pane.querySelector('[data-p4-alm-proj-title]');
    if (titleSpan) titleSpan.textContent = `Live Project ISA-18.2 Alarms · ${st.projectName}`;
  }

  const headChip = pane.querySelector('[data-p4-alm-head-chip]');
  if (headChip) {
    headChip.className = `chip ${activeCount > 0 ? 'crit' : 'ok'}`;
    headChip.textContent = `${activeCount} ACTIVE`;
  }

  const updEl = pane.querySelector('[data-p4-alm-updated]');
  if (updEl && st.lastUpdatedMs) {
    updEl.textContent = ` · Synced ${formatDateTime(st.lastUpdatedMs)}`;
  }

  const standCard = pane.querySelector('[data-p4-kpi-standing-card]');
  if (standCard) standCard.classList.toggle('crit', activeCount > 0);
  const standVal = pane.querySelector('[data-p4-kpi-standing]');
  if (standVal) standVal.textContent = String(activeCount);
  const standMeta = pane.querySelector('[data-p4-kpi-standing-meta]');
  if (standMeta) standMeta.textContent = `${unackCount} unack · ${ackCount} ack`;

  const sevChip = pane.querySelector('[data-p4-kpi-sev-chip]');
  if (sevChip) {
    if (critCount > 0) {
      sevChip.className = 'chip crit';
      sevChip.textContent = 'CRITICAL';
    } else if (highCount > 0) {
      sevChip.className = 'chip warn';
      sevChip.textContent = 'HIGH';
    } else {
      sevChip.className = 'chip ok';
      sevChip.textContent = 'CLEAR';
    }
  }
  const sevVal = pane.querySelector('[data-p4-kpi-sev]');
  if (sevVal) sevVal.textContent = `${critCount} CRIT · ${highCount} HIGH`;
  const sevMeta = pane.querySelector('[data-p4-kpi-sev-meta]');
  if (sevMeta) sevMeta.textContent = `${medCount} medium · ${lowCount} low`;

  const shelvedVal = pane.querySelector('[data-p4-kpi-shelved]');
  if (shelvedVal) shelvedVal.textContent = String(shelvedCount);

  const rulesChip = pane.querySelector('[data-p4-kpi-rules-chip]');
  if (rulesChip) {
    rulesChip.className = `chip ${rulesEnabled > 0 ? 'ok' : ''}`;
    rulesChip.textContent = rulesEnabled > 0 ? 'ARMED' : 'IDLE';
  }
  const rulesVal = pane.querySelector('[data-p4-kpi-rules]');
  if (rulesVal) rulesVal.textContent = `${rulesEnabled} / ${rulesTotal}`;
  const histMeta = pane.querySelector('[data-p4-kpi-history-meta]');
  if (histMeta) histMeta.textContent = `${historyTotal} logged alarm events`;
}

function renderEventsSection(pane, st) {
  const tbody = pane.querySelector('[data-p4-alm-tbody]');
  const pager = pane.querySelector('[data-p4-alm-pager]');
  if (!tbody || !pager) return;

  const { isViewer } = getCurrentAuth(st);
  const roAttr = isViewer ? 'disabled title="Viewer Role — Read Only"' : '';
  const items = Array.isArray(st.events?.items) ? st.events.items : [];
  const total = Number(st.events?.total || 0);
  const page = Number(st.events?.page || st.eventFilter.page || 1);
  const limit = Number(st.events?.limit || st.eventFilter.limit || 25);
  const totalPages = Math.max(1, Number(st.events?.totalPages || 1));

  if (st.initialLoading && !st.eventsLoaded) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:16px;">Loading live alarm events…</td></tr>`;
  } else if (items.length === 0) {
    const filtLabel = EVENT_STATE_FILTERS.find(([k]) => k === st.eventFilter.state)?.[1] || st.eventFilter.state.toUpperCase();
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:16px;">No alarm events in filter <strong>${escHtml(filtLabel)}</strong>${st.eventFilter.q || st.eventFilter.severity ? ' matching current search/severity criteria' : ''}.</td></tr>`;
  } else {
    tbody.innerHTML = items.map((ev) => {
      const evId = String(ev.id || '');
      const busy = st.busyEventIds.has(evId);
      const disAttr = isViewer ? roAttr : (busy ? 'disabled' : '');
      const stUpper = String(ev.state || '').toUpperCase();
      const sevUpper = String(ev.severity || '').toUpperCase();
      const sevCls = severityChipClass(ev.severity);
      const qCls = qualityChipClass(ev.liveQuality);
      const unit = ev.unit || '';

      const ackLine = ev.ackComment
        ? `<div style="font-size:9.5px;color:var(--text-muted);margin-top:2px;">Ack${ev.ackBy ? ` (${escHtml(ev.ackBy)})` : ''}: ${escHtml(ev.ackComment)}</div>`
        : '';
      const shelveLine = ev.shelveComment
        ? `<div style="font-size:9.5px;color:var(--status-warn);margin-top:2px;">Shelve: ${escHtml(ev.shelveComment)}</div>`
        : '';
      const clearedLine = ev.clearedAtMs
        ? `<div style="font-size:9.5px;color:var(--text-muted);">Clr: ${escHtml(formatDateTime(ev.clearedAtMs))}</div>`
        : '';

      let actionHtml = '<span style="color:var(--text-muted);">—</span>';
      if (stUpper === 'ACTIVE_UNACK') {
        actionHtml = `
          <div style="display:flex;gap:4px;flex-wrap:wrap;">
            <button type="button" class="btn sm ok" data-p4-ev-ack="${escHtml(evId)}" ${disAttr}>Ack</button>
            <button type="button" class="btn sm warn" data-p4-ev-shelve="${escHtml(evId)}" ${disAttr}>Shelve</button>
          </div>`;
      } else if (stUpper === 'ACTIVE_ACK') {
        actionHtml = `
          <div style="display:flex;gap:4px;flex-wrap:wrap;">
            <button type="button" class="btn sm warn" data-p4-ev-shelve="${escHtml(evId)}" ${disAttr}>Shelve</button>
          </div>`;
      } else if (stUpper === 'SHELVED') {
        actionHtml = `
          <div style="display:flex;gap:4px;flex-wrap:wrap;">
            <button type="button" class="btn sm primary" data-p4-ev-unshelve="${escHtml(evId)}" ${disAttr}>Unshelve</button>
          </div>`;
      }

      return `
        <tr data-p4-ev-row="${escHtml(evId)}">
          <td class="num" style="white-space:nowrap;">
            <div>${escHtml(formatDateTime(ev.raisedAtMs))}</div>
            ${clearedLine}
          </td>
          <td>
            <div class="num" style="font-weight:700;color:var(--text-primary);">${escHtml(ev.tagName || '—')}</div>
            <div style="font-size:10px;color:var(--text-muted);">${escHtml(ev.deviceName || '—')}</div>
          </td>
          <td>
            <div style="font-weight:600;color:var(--text-primary);">${escHtml(ev.ruleName || '—')}</div>
            <div class="num" style="font-size:10px;color:var(--text-secondary);">${escHtml(ev.thresholdText || '')}</div>
            ${ackLine}
            ${shelveLine}
          </td>
          <td class="num" style="white-space:nowrap;">
            <div style="font-size:10.5px;">Trig: <strong>${escHtml(formatLiveVal(ev.triggerValue, unit))}</strong></div>
            <div style="font-size:10px;color:var(--text-secondary);display:flex;align-items:center;gap:4px;margin-top:2px;">
              <span>Live: ${escHtml(formatLiveVal(ev.liveValue, unit))}</span>
              <span class="chip ${qCls}" style="min-height:17px;padding:0 5px;font-size:9px;">${escHtml(ev.liveQuality || 'N/A')}</span>
            </div>
          </td>
          <td style="white-space:nowrap;">
            <div style="display:flex;flex-direction:column;align-items:flex-start;gap:3px;">
              <span class="chip ${sevCls}" style="min-height:18px;padding:0 5px;font-size:9px;">${escHtml(sevUpper || 'INFO')}</span>
              ${formatEventStateBadge(ev)}
            </div>
          </td>
          <td style="white-space:nowrap;">${actionHtml}</td>
        </tr>`;
    }).join('');
  }

  const startIdx = total === 0 ? 0 : (page - 1) * limit + 1;
  const endIdx = Math.min(total, page * limit);
  pager.innerHTML = `
    <span class="num">Showing ${startIdx}–${endIdx} of ${total} events · Page ${page} / ${totalPages}</span>
    <div style="display:flex;gap:4px;">
      <button type="button" class="btn sm" data-p4-ev-prev ${page <= 1 ? 'disabled' : ''}>← Prev</button>
      <button type="button" class="btn sm" data-p4-ev-next ${page >= totalPages ? 'disabled' : ''}>Next →</button>
    </div>`;
}

function buildTagOptionsHtml(tags, selectedTagName) {
  const list = Array.isArray(tags) ? tags : [];
  const hasSelected = selectedTagName && list.some((t) => t.tag === selectedTagName);
  const opts = [];

  if (selectedTagName && !hasSelected) {
    opts.push(`<option value="${escHtml(selectedTagName)}" selected>${escHtml(selectedTagName)} (current rule tag)</option>`);
  }

  if (list.length === 0 && !selectedTagName) {
    opts.push('<option value="">— No registered tags found in project —</option>');
  } else {
    for (const t of list) {
      const meta = [t.deviceName || t.deviceId, t.dataType, t.unit].filter(Boolean).join(' · ');
      const label = meta ? `${t.tag} (${meta})` : t.tag;
      opts.push(`<option value="${escHtml(t.tag)}" ${t.tag === selectedTagName ? 'selected' : ''}>${escHtml(label)}</option>`);
    }
  }
  return opts.join('');
}

function renderSelectedTagHint(pane, st, tagName) {
  const hint = pane.querySelector('[data-rf-tag-hint]');
  if (!hint) return;
  const found = (st.tags || []).find((t) => t.tag === tagName);
  if (!found) {
    hint.innerHTML = '';
    return;
  }
  const qCls = qualityChipClass(found.quality);
  hint.innerHTML = `
    <span style="color:var(--text-muted);">Live:</span>
    <strong class="num">${escHtml(formatLiveVal(found.value, found.unit))}</strong>
    <span class="chip ${qCls}" style="min-height:16px;padding:0 4px;font-size:8.5px;">${escHtml(found.quality || 'DISCONNECTED')}</span>
    <span style="color:var(--text-muted);">Type: ${escHtml(found.dataType || 'number')}</span>`;
}

function renderRuleFormSection(pane, st) {
  const wrap = pane.querySelector('[data-p4-rule-form-wrap]');
  if (!wrap) return;

  const ed = st.editor;
  if (!ed) {
    wrap.innerHTML = '';
    return;
  }

  const { isViewer } = getCurrentAuth(st);
  const roDis = isViewer || st.savingRule ? 'disabled' : '';
  const defaultTag = ed.tagName || (st.tags[0]?.tag || '');

  wrap.innerHTML = `
    <form data-p4-rule-form style="border:1px solid var(--flow-cyan-border);background:var(--bg-elevated);padding:8px;margin-bottom:8px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px;">
        <strong style="font-size:11px;color:var(--flow-cyan);">${escHtml(ed.mode === 'edit' ? `Edit Rule · ${ed.name || ed.id}` : 'New ISA-18.2 Alarm Rule')}</strong>
        <button type="button" class="btn sm" data-p4-rule-cancel>Cancel</button>
      </div>

      <div style="margin-bottom:5px;">
        <label style="font-size:9.5px;color:var(--text-muted);display:block;margin-bottom:2px;">Rule Name</label>
        <input type="text" class="input" data-rf-name value="${escHtml(ed.name || '')}" placeholder="e.g. Chiller Supply Overtemp High" style="padding:3px 6px;font-size:11px;" ${roDis} />
      </div>

      <div style="margin-bottom:5px;">
        <label style="font-size:9.5px;color:var(--text-muted);display:block;margin-bottom:2px;">Project Tag</label>
        <select class="tb-select" data-rf-tag style="width:100%;max-width:none;height:25px;line-height:23px;font-size:11px;" ${roDis}>
          ${buildTagOptionsHtml(st.tags, defaultTag)}
        </select>
        <div data-rf-tag-hint style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;font-size:9.5px;margin-top:3px;"></div>
      </div>

      <div style="display:grid;grid-template-columns:82px 1fr 1fr;gap:5px;margin-bottom:5px;">
        <div>
          <label style="font-size:9.5px;color:var(--text-muted);display:block;margin-bottom:2px;">Operator</label>
          <select class="tb-select num" data-rf-op style="width:100%;max-width:none;height:25px;line-height:23px;font-size:11px;" ${roDis}>
            ${OPERATORS.map((op) => `<option value="${escHtml(op)}" ${ed.operator === op ? 'selected' : ''}>${escHtml(op)}</option>`).join('')}
          </select>
        </div>
        <div>
          <label style="font-size:9.5px;color:var(--text-muted);display:block;margin-bottom:2px;">Threshold</label>
          <input type="text" class="input num" data-rf-threshold value="${escHtml(ed.threshold ?? '')}" placeholder="e.g. 85.0" style="padding:3px 6px;font-size:11px;" ${roDis} />
        </div>
        <div>
          <label style="font-size:9.5px;color:var(--text-muted);display:block;margin-bottom:2px;">Severity</label>
          <select class="tb-select" data-rf-sev style="width:100%;max-width:none;height:25px;line-height:23px;font-size:11px;" ${roDis}>
            ${SEVERITIES.map(([val, lbl]) => `<option value="${val}" ${ed.severity === val ? 'selected' : ''}>${lbl}</option>`).join('')}
          </select>
        </div>
      </div>

      <div style="display:grid;grid-template-columns:1fr 1fr;gap:5px;margin-bottom:6px;">
        <div>
          <label style="font-size:9.5px;color:var(--text-muted);display:block;margin-bottom:2px;">Deadband</label>
          <input type="number" class="input num" data-rf-deadband step="any" min="0" value="${escHtml(ed.deadband ?? 0)}" style="padding:3px 6px;font-size:11px;" ${roDis} />
        </div>
        <div>
          <label style="font-size:9.5px;color:var(--text-muted);display:block;margin-bottom:2px;">On-Delay (sec)</label>
          <input type="number" class="input num" data-rf-delay step="1" min="0" value="${escHtml(ed.delaySeconds ?? 0)}" style="padding:3px 6px;font-size:11px;" ${roDis} />
        </div>
      </div>

      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:10.5px;color:var(--text-secondary);">
          <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
            <input type="checkbox" data-rf-enabled ${ed.enabled ? 'checked' : ''} ${roDis} />
            <span>Enabled</span>
          </label>
          <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
            <input type="checkbox" data-rf-ack ${ed.acknowledgeRequired !== false ? 'checked' : ''} ${roDis} />
            <span>Ack Required</span>
          </label>
        </div>
        <button type="submit" class="btn sm ok" data-p4-rule-save ${roDis}>${st.savingRule ? 'Saving…' : (ed.mode === 'edit' ? 'Update Rule' : 'Save Rule')}</button>
      </div>
    </form>`;

  renderSelectedTagHint(pane, st, defaultTag);
}

function renderRulesSection(pane, st) {
  const titleEl = pane.querySelector('[data-p4-rules-title]');
  const listEl = pane.querySelector('[data-p4-rules-list]');
  const pagerEl = pane.querySelector('[data-p4-rules-pager]');
  if (!listEl) return;

  const { isViewer } = getCurrentAuth(st);
  const roAttr = isViewer ? 'disabled title="Viewer Role — Read Only"' : '';
  const items = Array.isArray(st.rules?.items) ? st.rules.items : [];
  const total = Number(st.rules?.total ?? items.length);
  const page = Number(st.rules?.page || st.ruleFilter.page || 1);
  const totalPages = Math.max(1, Number(st.rules?.totalPages || 1));

  if (titleEl) {
    titleEl.textContent = `Alarm Setup · Rules (${total})`;
  }

  if (st.initialLoading && !st.rulesLoaded) {
    listEl.innerHTML = `<div style="padding:12px;text-align:center;color:var(--text-muted);font-size:11px;">Loading alarm rules…</div>`;
  } else if (items.length === 0) {
    listEl.innerHTML = `<div style="padding:12px;text-align:center;color:var(--text-muted);font-size:11px;">${
      st.ruleFilter.q || st.ruleFilter.enabled
        ? 'No alarm rules match the current filter.'
        : 'No alarm rules configured. Click "+ New Rule" to author one.'
    }</div>`;
  } else {
    listEl.innerHTML = items.map((r) => {
      const rid = String(r.id || '');
      const busy = st.busyRuleIds.has(rid);
      const disAttr = isViewer ? roAttr : (busy ? 'disabled' : '');
      const sevCls = severityChipClass(r.severity);
      const sevLabel = String(r.severity || 'high').toUpperCase();
      const condText = r.thresholdText || `${r.operator || ''} ${r.threshold ?? ''}`.trim();
      const devSuffix = r.deviceName ? ` (${r.deviceName})` : '';
      const ackTxt = r.acknowledgeRequired === false ? 'Auto-Ack' : 'Ack Req';

      return `
        <div class="kv-item" data-p4-rule-row="${escHtml(rid)}" style="align-items:flex-start;gap:6px;">
          <div style="min-width:0;flex:1;">
            <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
              <span class="chip ${sevCls}" style="min-height:18px;font-size:9px;padding:0 5px;">${escHtml(sevLabel)}</span>
              <strong style="font-size:11.5px;color:var(--text-primary);word-break:break-word;">${escHtml(r.name || rid)}</strong>
            </div>
            <div class="num" style="color:var(--flow-cyan);font-size:10.5px;margin-top:2px;word-break:break-word;">${escHtml(r.tagName || '—')}${escHtml(devSuffix)}</div>
            <div class="num" style="font-size:10.5px;color:var(--text-secondary);margin-top:2px;">${escHtml(condText)}</div>
            <div class="num" style="font-size:9.5px;color:var(--text-muted);margin-top:1px;">DB: ±${escHtml(r.deadband ?? 0)} · Delay: ${escHtml(r.delaySeconds ?? 0)}s · ${escHtml(ackTxt)}</div>
          </div>
          <div style="display:flex;gap:3px;flex-shrink:0;flex-wrap:wrap;justify-content:flex-end;">
            <button type="button" class="btn sm ${r.enabled ? 'ok' : ''}" data-p4-rule-toggle="${escHtml(rid)}" ${disAttr}>${r.enabled ? 'ON' : 'OFF'}</button>
            <button type="button" class="btn sm" data-p4-rule-edit="${escHtml(rid)}" ${disAttr}>Edit</button>
            <button type="button" class="btn sm crit" data-p4-rule-del="${escHtml(rid)}" ${disAttr}>Delete</button>
          </div>
        </div>`;
    }).join('');
  }

  if (pagerEl) {
    if (totalPages > 1) {
      pagerEl.style.display = 'flex';
      pagerEl.innerHTML = `
        <span class="num">Page ${page} / ${totalPages} (${total})</span>
        <div style="display:flex;gap:4px;">
          <button type="button" class="btn sm" data-p4-rules-prev ${page <= 1 ? 'disabled' : ''}>← Prev</button>
          <button type="button" class="btn sm" data-p4-rules-next ${page >= totalPages ? 'disabled' : ''}>Next →</button>
        </div>`;
    } else {
      pagerEl.style.display = 'none';
      pagerEl.innerHTML = '';
    }
  }
}

function updateShelveCountdowns(pane, st) {
  if (st.destroyed) return;
  const nodes = pane.querySelectorAll('[data-shelve-until]');
  nodes.forEach((el) => {
    const until = Number(el.getAttribute('data-shelve-until') || 0);
    if (until > 0) {
      el.textContent = formatCountdown(until);
    }
  });
}

async function refreshTags(pane, st) {
  if (st.destroyed || !st.projectId) return;
  abortAndClear(st, 'tagsController');
  const ac = new AbortController();
  st.tagsController = ac;

  try {
    const res = await getAlarmTags(st.projectId, { signal: ac.signal });
    if (st.destroyed || ac.signal.aborted) return;
    st.tags = Array.isArray(res?.tags) ? res.tags : [];
    st.devices = Array.isArray(res?.devices) ? res.devices : [];

    // Update live tag dropdown if form is open and tag list was previously empty
    if (st.editor) {
      const sel = pane.querySelector('[data-rf-tag]');
      if (sel) {
        const currentVal = sel.value || st.editor.tagName || (st.tags[0]?.tag || '');
        sel.innerHTML = buildTagOptionsHtml(st.tags, currentVal);
        renderSelectedTagHint(pane, st, sel.value);
      }
    }
  } catch (err) {
    if (isAbortError(err) || st.destroyed) return;
    // Non-fatal: surface inline only if user opens rule editor
  }
}

async function refreshAll(pane, st, { includeTags = false, silent = false } = {}) {
  if (st.destroyed || !st.projectId) return;

  abortAndClear(st, 'pollController');
  const ac = new AbortController();
  st.pollController = ac;

  try {
    const jobs = [
      getAlarmsSummary(st.projectId, { signal: ac.signal }),
      listAlarmEvents(st.projectId, st.eventFilter, { signal: ac.signal }),
      listAlarmRules(st.projectId, st.ruleFilter, { signal: ac.signal }),
    ];
    if (includeTags) {
      jobs.push(getAlarmTags(st.projectId, { signal: ac.signal }));
    }

    const [sumRes, evRes, rulesRes, tagsRes] = await Promise.all(jobs);
    if (st.destroyed || ac.signal.aborted) return;

    st.summary = sumRes || null;
    st.events = evRes || { items: [], total: 0, page: 1, limit: st.eventFilter.limit, totalPages: 1 };
    st.rules = rulesRes || { items: [], total: 0, page: 1, limit: st.ruleFilter.limit, totalPages: 1 };
    if (includeTags && tagsRes) {
      st.tags = Array.isArray(tagsRes.tags) ? tagsRes.tags : [];
      st.devices = Array.isArray(tagsRes.devices) ? tagsRes.devices : [];
    }

    st.initialLoading = false;
    st.eventsLoaded = true;
    st.rulesLoaded = true;
    st.lastUpdatedMs = Date.now();

    renderSummarySection(pane, st);
    renderEventsSection(pane, st);
    renderRulesSection(pane, st);

    if (includeTags && st.editor) {
      const sel = pane.querySelector('[data-rf-tag]');
      if (sel) {
        const currentVal = sel.value || st.editor.tagName || (st.tags[0]?.tag || '');
        sel.innerHTML = buildTagOptionsHtml(st.tags, currentVal);
        renderSelectedTagHint(pane, st, sel.value);
      }
    }
  } catch (err) {
    if (isAbortError(err) || st.destroyed) return;
    st.initialLoading = false;
    if (!silent) {
      setFeedback(pane, st, 'err', err?.message || 'Failed to load live alarms data.');
    }
    if (!st.eventsLoaded) renderEventsSection(pane, st);
    if (!st.rulesLoaded) renderRulesSection(pane, st);
  }
}

function schedulePolling(pane, st) {
  clearTimer(st, 'pollTimer', true);
  if (st.destroyed || !st.projectId || st.pollMs <= 0) return;

  st.pollTimer = setInterval(() => {
    if (st.destroyed) return;
    void refreshAll(pane, st, { includeTags: false, silent: true });
  }, st.pollMs);
}

function getAuditComment(pane) {
  const input = pane.querySelector('[data-p4-alm-comment]');
  return {
    input,
    comment: String(input?.value || '').trim(),
  };
}

function getShelveMinutes(pane) {
  const sel = pane.querySelector('[data-p4-alm-shelve-mins]');
  const mins = Number(sel?.value || 60);
  return Number.isFinite(mins) && mins >= 1 && mins <= 10080 ? mins : 60;
}

async function handleEventAction(pane, st, action, eventId) {
  const { isViewer, actor } = getCurrentAuth(st);
  if (isViewer || !eventId || st.busyEventIds.has(eventId)) return;

  const { input: commentInput, comment } = getAuditComment(pane);
  if ((action === 'ack' || action === 'shelve') && !comment) {
    setFeedback(
      pane,
      st,
      'err',
      `ISA-18.2 requires a non-empty operator audit comment before ${action === 'ack' ? 'acknowledging' : 'shelving'} an alarm.`
    );
    commentInput?.focus();
    return;
  }

  st.busyEventIds.add(eventId);
  renderEventsSection(pane, st);

  abortAndClear(st, 'mutationController');
  const ac = new AbortController();
  st.mutationController = ac;

  try {
    if (action === 'ack') {
      await ackAlarmEvent(eventId, { projectId: st.projectId, comment, actor }, { signal: ac.signal });
      setFeedback(pane, st, 'ok', `Alarm acknowledged by ${actor} (audit comment logged).`, 4500);
    } else if (action === 'shelve') {
      const minutes = getShelveMinutes(pane);
      await shelveAlarmEvent(eventId, { projectId: st.projectId, comment, minutes, actor }, { signal: ac.signal });
      setFeedback(pane, st, 'ok', `Alarm shelved for ${minutes}m by ${actor} (audit comment logged).`, 4500);
    } else if (action === 'unshelve') {
      await unshelveAlarmEvent(eventId, { projectId: st.projectId, actor }, { signal: ac.signal });
      setFeedback(pane, st, 'ok', `Alarm unshelved by ${actor}.`, 4500);
    }
    if (!st.destroyed) {
      await refreshAll(pane, st, { includeTags: false, silent: false });
    }
  } catch (err) {
    if (!isAbortError(err) && !st.destroyed) {
      setFeedback(pane, st, 'err', err?.message || `Failed to ${action} alarm event.`);
    }
  } finally {
    st.busyEventIds.delete(eventId);
    if (!st.destroyed) renderEventsSection(pane, st);
  }
}

async function handleRuleToggle(pane, st, ruleId) {
  const { isViewer, actor } = getCurrentAuth(st);
  if (isViewer || !ruleId || st.busyRuleIds.has(ruleId)) return;
  const rule = (st.rules?.items || []).find((r) => r.id === ruleId);
  if (!rule) return;

  st.busyRuleIds.add(ruleId);
  renderRulesSection(pane, st);

  abortAndClear(st, 'mutationController');
  const ac = new AbortController();
  st.mutationController = ac;

  try {
    const nextEnabled = !rule.enabled;
    await updateAlarmRule(
      ruleId,
      { projectId: st.projectId, enabled: nextEnabled, actor },
      { signal: ac.signal }
    );
    if (!st.destroyed) {
      setFeedback(pane, st, 'ok', `Rule "${rule.name}" ${nextEnabled ? 'enabled' : 'disabled'}.`, 4000);
      await refreshAll(pane, st, { includeTags: false, silent: false });
    }
  } catch (err) {
    if (!isAbortError(err) && !st.destroyed) {
      setFeedback(pane, st, 'err', err?.message || 'Failed to toggle alarm rule.');
    }
  } finally {
    st.busyRuleIds.delete(ruleId);
    if (!st.destroyed) renderRulesSection(pane, st);
  }
}

async function handleRuleDelete(pane, st, ruleId) {
  const { isViewer, actor } = getCurrentAuth(st);
  if (isViewer || !ruleId || st.busyRuleIds.has(ruleId)) return;
  const rule = (st.rules?.items || []).find((r) => r.id === ruleId);

  st.busyRuleIds.add(ruleId);
  renderRulesSection(pane, st);

  abortAndClear(st, 'mutationController');
  const ac = new AbortController();
  st.mutationController = ac;

  try {
    await deleteAlarmRule(ruleId, { projectId: st.projectId, actor }, { signal: ac.signal });
    if (!st.destroyed) {
      if (st.editor?.id === ruleId) {
        st.editor = null;
        renderRuleFormSection(pane, st);
      }
      setFeedback(pane, st, 'ok', `Deleted alarm rule "${rule?.name || ruleId}".`, 4000);
      await refreshAll(pane, st, { includeTags: false, silent: false });
    }
  } catch (err) {
    if (!isAbortError(err) && !st.destroyed) {
      setFeedback(pane, st, 'err', err?.message || 'Failed to delete alarm rule.');
    }
  } finally {
    st.busyRuleIds.delete(ruleId);
    if (!st.destroyed) renderRulesSection(pane, st);
  }
}

async function handleRuleSubmit(pane, st, form) {
  const { isViewer, actor } = getCurrentAuth(st);
  if (isViewer || st.savingRule || !st.editor) return;

  const name = String(form.querySelector('[data-rf-name]')?.value || '').trim();
  const tagName = String(form.querySelector('[data-rf-tag]')?.value || '').trim();
  const operator = String(form.querySelector('[data-rf-op]')?.value || '>').trim();
  const rawThreshold = String(form.querySelector('[data-rf-threshold]')?.value || '').trim();
  const severity = String(form.querySelector('[data-rf-sev]')?.value || 'high').trim();
  const rawDeadband = form.querySelector('[data-rf-deadband]')?.value;
  const rawDelay = form.querySelector('[data-rf-delay]')?.value;
  const enabled = Boolean(form.querySelector('[data-rf-enabled]')?.checked);
  const acknowledgeRequired = Boolean(form.querySelector('[data-rf-ack]')?.checked);

  if (!tagName) {
    setFeedback(pane, st, 'err', 'Please select a registered project tag for this alarm rule.');
    return;
  }
  if (rawThreshold === '') {
    setFeedback(pane, st, 'err', 'Threshold value is required.');
    form.querySelector('[data-rf-threshold]')?.focus();
    return;
  }

  const deadband = rawDeadband === '' || rawDeadband === undefined ? 0 : Number(rawDeadband);
  const delaySeconds = rawDelay === '' || rawDelay === undefined ? 0 : Number(rawDelay);
  if (!Number.isFinite(deadband) || deadband < 0) {
    setFeedback(pane, st, 'err', 'Deadband must be a non-negative number.');
    return;
  }
  if (!Number.isFinite(delaySeconds) || delaySeconds < 0) {
    setFeedback(pane, st, 'err', 'On-delay (sec) must be a non-negative number.');
    return;
  }

  const tagMeta = (st.tags || []).find((t) => t.tag === tagName) || null;
  const threshold = parseFormThreshold(rawThreshold, operator, tagMeta);
  const deviceId = tagMeta?.deviceId || st.editor.deviceId || null;

  st.savingRule = true;
  const saveBtn = form.querySelector('[data-p4-rule-save]');
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving…';
  }

  abortAndClear(st, 'mutationController');
  const ac = new AbortController();
  st.mutationController = ac;

  try {
    const payload = {
      projectId: st.projectId,
      name: name || `${tagName} ${operator} ${rawThreshold}`,
      tagName,
      deviceId,
      operator,
      threshold,
      severity,
      deadband,
      delaySeconds,
      acknowledgeRequired,
      enabled,
      actor,
    };

    if (st.editor.mode === 'edit' && st.editor.id) {
      await updateAlarmRule(st.editor.id, payload, { signal: ac.signal });
      setFeedback(pane, st, 'ok', `Updated alarm rule "${payload.name}".`, 4500);
    } else {
      await createAlarmRule(payload, { signal: ac.signal });
      setFeedback(pane, st, 'ok', `Created alarm rule "${payload.name}" (${enabled ? 'ENABLED' : 'DRAFT'}).`, 4500);
    }

    if (!st.destroyed) {
      st.editor = null;
      st.savingRule = false;
      renderRuleFormSection(pane, st);
      await refreshAll(pane, st, { includeTags: false, silent: false });
    }
  } catch (err) {
    st.savingRule = false;
    if (!isAbortError(err) && !st.destroyed) {
      setFeedback(pane, st, 'err', err?.message || 'Failed to save alarm rule.');
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = st.editor?.mode === 'edit' ? 'Update Rule' : 'Save Rule';
      }
    }
  }
}

export async function renderModule(pane, ctx = {}) {
  if (!pane) return;
  unmountModule(pane);
  ensureP4LiveShellStyles(pane.ownerDocument || document);

  const resolved = resolveActiveProject(ctx);
  const projects = Array.isArray(ctx.projects) ? ctx.projects : [];
  const activeProjectId = resolved.projectId;
  const activeProjectName = resolved.projectName || activeProjectId;
  const isViewer = resolved.role === 'viewer';
  const roAttr = isViewer ? 'disabled title="Viewer Role — Read Only"' : '';

  const st = {
    ctx,
    projectId: activeProjectId,
    projectName: activeProjectName,
    projectNameResolved: false,
    destroyed: false,
    pollMs: 5000,
    pollTimer: null,
    countdownTimer: null,
    searchDebounceTimer: null,
    ruleSearchDebounceTimer: null,
    feedbackTimer: null,
    pollController: null,
    tagsController: null,
    mutationController: null,
    initialLoading: true,
    eventsLoaded: false,
    rulesLoaded: false,
    lastUpdatedMs: 0,
    summary: null,
    events: null,
    rules: null,
    tags: [],
    devices: [],
    editor: null,
    savingRule: false,
    feedback: null,
    busyEventIds: new Set(),
    busyRuleIds: new Set(),
    eventFilter: {
      state: 'active',
      severity: '',
      q: '',
      page: 1,
      limit: 25,
    },
    ruleFilter: {
      q: '',
      severity: '',
      enabled: '',
      page: 1,
      limit: 50,
    },
  };
  paneStates.set(pane, st);

  const pollControlsHtml = `
    <div class="seg-group" data-p4-alm-poll-group aria-label="Polling Interval">
      <button type="button" class="seg-btn ${st.pollMs === 2000 ? 'active' : ''}" data-p4-alm-poll="2000">2s</button>
      <button type="button" class="seg-btn ${st.pollMs === 5000 ? 'active' : ''}" data-p4-alm-poll="5000">5s</button>
      <button type="button" class="seg-btn ${st.pollMs === 0 ? 'active' : ''}" data-p4-alm-poll="0">Paused</button>
    </div>
    <button type="button" class="btn sm" data-p4-alm-refresh ${!activeProjectId ? 'disabled' : ''}>↻ Refresh</button>
  `;

  const bannerHtml = buildProjectBannerHtml({
    sectionBadge: 'P4 LIVE · ISA-18.2 ALARMS',
    projects,
    activeProjectId,
    activeProjectName,
    extraHtml: pollControlsHtml,
  });

  if (!activeProjectId) {
    pane.innerHTML = `
      <div class="p4-live-host" style="margin-top:0;padding-top:0;border-top:none;">
        ${bannerHtml}
        <div class="p4-live-empty">
          <strong>No Live SCADA Project Selected</strong>
          <div style="margin-top:4px;">Select an active project from the dropdown above to monitor real-time ISA-18.2 alarms, log operator acknowledgements, and author alarm rules.</div>
        </div>
      </div>`;
    bindProjectSelector(pane, projects, (proj) => ctx.selectLiveProject?.(proj));
    return;
  }

  pane.innerHTML = `
    <div class="p4-live-host" style="margin-top:0;padding-top:0;border-top:none;">
      ${bannerHtml}

      <div data-p4-alm-feedback></div>

      <div class="view-header">
        <div>
          <div class="view-title">
            <span data-p4-alm-proj-title>Live Project ISA-18.2 Alarms · ${escHtml(activeProjectName)}</span>
            <span class="chip ok" data-p4-alm-head-chip>0 ACTIVE</span>
            ${isViewer ? '<span class="chip">VIEWER · READ ONLY</span>' : ''}
          </div>
          <div class="view-sub">Real-time ISA-18.2 alarm evaluation, mandatory audit Ack/Shelve &amp; live rule authoring<span class="num" data-p4-alm-updated></span></div>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn sm" data-p4-alm-export>⬇ Export Alarm CSV</button>
          <button type="button" class="btn sm primary" data-p4-alm-open-log>Open Project Event Log →</button>
        </div>
      </div>

      <div class="grid-4">
        <div class="kpi-card" data-p4-kpi-standing-card>
          <div class="kpi-label"><span>Active Standing Alarms</span><span class="chip">ISA-18.2</span></div>
          <div class="kpi-value num" data-p4-kpi-standing>0</div>
          <div class="kpi-meta" data-p4-kpi-standing-meta>0 unack · 0 ack</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Critical / High Severity</span><span class="chip ok" data-p4-kpi-sev-chip>CLEAR</span></div>
          <div class="kpi-value num" data-p4-kpi-sev style="font-size:17px;">0 CRIT · 0 HIGH</div>
          <div class="kpi-meta" data-p4-kpi-sev-meta>0 medium · 0 low</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Shelved Alarms</span><span class="chip warn">Audit Logged</span></div>
          <div class="kpi-value num" data-p4-kpi-shelved>0</div>
          <div class="kpi-meta">Timed auto-expire</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Alarm Rules &amp; Log</span><span class="chip" data-p4-kpi-rules-chip>IDLE</span></div>
          <div class="kpi-value num" data-p4-kpi-rules>0 / 0</div>
          <div class="kpi-meta" data-p4-kpi-history-meta>0 logged alarm events</div>
        </div>
      </div>

      <div class="grid-2-1">
        <div class="panel" style="margin:0;">
          <div class="panel-head">
            <span class="pane-title">Triggered Alarms &amp; Alarm Log</span>
            <div class="seg-group" data-p4-alm-state-group>
              ${EVENT_STATE_FILTERS.map(([val, lbl]) => `
                <button type="button" class="seg-btn ${st.eventFilter.state === val ? 'active' : ''}" data-p4-alm-state="${escHtml(val)}">${escHtml(lbl)}</button>
              `).join('')}
            </div>
          </div>

          <div class="p4-live-toolbar">
            <input
              type="text"
              class="input"
              data-p4-alm-comment
              aria-label="ISA-18.2 operator audit comment"
              placeholder="ISA-18.2 operator audit comment (required for Ack / Shelve)…"
              style="flex:1 1 220px;min-width:170px;height:25px;font-size:11px;padding:2px 7px;"
              ${roAttr}
            />
            <select class="tb-select" data-p4-alm-shelve-mins aria-label="Shelve duration" style="height:25px;line-height:23px;font-size:11px;max-width:128px;" ${roAttr}>
              ${SHELVE_OPTIONS.map(([mins, lbl]) => `<option value="${mins}" ${mins === 60 ? 'selected' : ''}>${escHtml(lbl)}</option>`).join('')}
            </select>
            <select class="tb-select" data-p4-alm-sev aria-label="Filter by severity" style="height:25px;line-height:23px;font-size:11px;max-width:126px;">
              <option value="">All Severities</option>
              ${SEVERITIES.map(([val, lbl]) => `<option value="${val}">${lbl}</option>`).join('')}
            </select>
            <input
              type="search"
              class="input"
              data-p4-alm-search
              aria-label="Search alarm events"
              placeholder="Search tag, rule, device…"
              style="flex:0 1 165px;min-width:120px;height:25px;font-size:11px;padding:2px 7px;"
            />
          </div>

          <div class="table-wrap">
            <table class="data-table compact">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Tag / Device</th>
                  <th>Rule &amp; Condition</th>
                  <th>Trigger / Live Value</th>
                  <th>Severity &amp; State</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody data-p4-alm-tbody>
                <tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:16px;">Loading live alarm events…</td></tr>
              </tbody>
            </table>
          </div>

          <div class="p4-live-pager" data-p4-alm-pager></div>
        </div>

        <div class="panel" style="margin:0;">
          <div class="panel-head">
            <span class="pane-title" data-p4-rules-title>Alarm Setup · Rules (0)</span>
            <button type="button" class="btn sm primary" data-p4-rule-new ${roAttr}>+ New Rule</button>
          </div>

          <div class="p4-live-toolbar">
            <input
              type="search"
              class="input"
              data-p4-rule-search
              aria-label="Filter alarm rules"
              placeholder="Filter rules by name or tag…"
              style="flex:1 1 140px;min-width:110px;height:24px;font-size:11px;padding:2px 7px;"
            />
            <select class="tb-select" data-p4-rule-enabled aria-label="Filter rule status" style="height:24px;line-height:22px;font-size:11px;max-width:104px;">
              <option value="">All Rules</option>
              <option value="true">Enabled</option>
              <option value="false">Disabled</option>
            </select>
          </div>

          <div class="panel-body" style="padding:6px;">
            <div data-p4-rule-form-wrap></div>
            <div class="kv-table" data-p4-rules-list>
              <div style="padding:12px;text-align:center;color:var(--text-muted);font-size:11px;">Loading alarm rules…</div>
            </div>
          </div>

          <div class="p4-live-pager" data-p4-rules-pager style="display:none;"></div>
        </div>
      </div>
    </div>
  `;

  // Project switcher
  bindProjectSelector(pane, projects, (proj) => ctx.selectLiveProject?.(proj));

  // Polling interval controls
  pane.querySelectorAll('[data-p4-alm-poll]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ms = Number(btn.getAttribute('data-p4-alm-poll') || 0);
      st.pollMs = Number.isFinite(ms) ? ms : 5000;
      pane.querySelectorAll('[data-p4-alm-poll]').forEach((b) => {
        b.classList.toggle('active', Number(b.getAttribute('data-p4-alm-poll')) === st.pollMs);
      });
      schedulePolling(pane, st);
    });
  });

  // Manual refresh
  pane.querySelector('[data-p4-alm-refresh]')?.addEventListener('click', () => {
    void refreshAll(pane, st, { includeTags: true, silent: false });
  });

  // Export CSV
  pane.querySelector('[data-p4-alm-export]')?.addEventListener('click', () => {
    const url = buildAlarmEventsExportUrl(st.projectId, {
      state: st.eventFilter.state,
      severity: st.eventFilter.severity,
      q: st.eventFilter.q,
    });
    triggerUrlDownload(url);
  });

  // Open Project Event Log -> live reports/events section (or reports view fallback)
  pane.querySelector('[data-p4-alm-open-log]')?.addEventListener('click', () => {
    if (typeof ctx.openP4LiveSection === 'function') {
      ctx.openP4LiveSection('reports');
    } else {
      ctx.setView?.('reports');
    }
  });

  // Feedback dismiss (delegated)
  pane.querySelector('[data-p4-alm-feedback]')?.addEventListener('click', (e) => {
    if (e.target.closest('[data-p4-alm-fb-close]')) {
      setFeedback(pane, st, '', '');
    }
  });

  // Event state filter buttons
  pane.querySelectorAll('[data-p4-alm-state]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextState = btn.getAttribute('data-p4-alm-state') || 'active';
      if (st.eventFilter.state === nextState) return;
      st.eventFilter.state = nextState;
      st.eventFilter.page = 1;
      pane.querySelectorAll('[data-p4-alm-state]').forEach((b) => {
        b.classList.toggle('active', b.getAttribute('data-p4-alm-state') === nextState);
      });
      void refreshAll(pane, st, { includeTags: false, silent: false });
    });
  });

  // Event severity filter
  pane.querySelector('[data-p4-alm-sev]')?.addEventListener('change', (e) => {
    st.eventFilter.severity = String(e.target.value || '').trim();
    st.eventFilter.page = 1;
    void refreshAll(pane, st, { includeTags: false, silent: false });
  });

  // Event search box (debounced)
  pane.querySelector('[data-p4-alm-search]')?.addEventListener('input', (e) => {
    st.eventFilter.q = String(e.target.value || '').trim();
    st.eventFilter.page = 1;
    clearTimer(st, 'searchDebounceTimer', false);
    st.searchDebounceTimer = setTimeout(() => {
      if (st.destroyed) return;
      void refreshAll(pane, st, { includeTags: false, silent: false });
    }, 260);
  });

  // Event table actions (delegated)
  pane.querySelector('[data-p4-alm-tbody]')?.addEventListener('click', (e) => {
    const ackBtn = e.target.closest('[data-p4-ev-ack]');
    if (ackBtn && !ackBtn.disabled) {
      void handleEventAction(pane, st, 'ack', ackBtn.getAttribute('data-p4-ev-ack'));
      return;
    }
    const shBtn = e.target.closest('[data-p4-ev-shelve]');
    if (shBtn && !shBtn.disabled) {
      void handleEventAction(pane, st, 'shelve', shBtn.getAttribute('data-p4-ev-shelve'));
      return;
    }
    const unshBtn = e.target.closest('[data-p4-ev-unshelve]');
    if (unshBtn && !unshBtn.disabled) {
      void handleEventAction(pane, st, 'unshelve', unshBtn.getAttribute('data-p4-ev-unshelve'));
    }
  });

  // Event pager (delegated)
  pane.querySelector('[data-p4-alm-pager]')?.addEventListener('click', (e) => {
    if (e.target.closest('[data-p4-ev-prev]') && st.eventFilter.page > 1) {
      st.eventFilter.page -= 1;
      void refreshAll(pane, st, { includeTags: false, silent: false });
      return;
    }
    const totalPages = Math.max(1, Number(st.events?.totalPages || 1));
    if (e.target.closest('[data-p4-ev-next]') && st.eventFilter.page < totalPages) {
      st.eventFilter.page += 1;
      void refreshAll(pane, st, { includeTags: false, silent: false });
    }
  });

  // Rule search & status filters
  pane.querySelector('[data-p4-rule-search]')?.addEventListener('input', (e) => {
    st.ruleFilter.q = String(e.target.value || '').trim();
    st.ruleFilter.page = 1;
    clearTimer(st, 'ruleSearchDebounceTimer', false);
    st.ruleSearchDebounceTimer = setTimeout(() => {
      if (st.destroyed) return;
      void refreshAll(pane, st, { includeTags: false, silent: false });
    }, 260);
  });

  pane.querySelector('[data-p4-rule-enabled]')?.addEventListener('change', (e) => {
    st.ruleFilter.enabled = String(e.target.value || '').trim();
    st.ruleFilter.page = 1;
    void refreshAll(pane, st, { includeTags: false, silent: false });
  });

  // New Rule button
  pane.querySelector('[data-p4-rule-new]')?.addEventListener('click', () => {
    if (getCurrentAuth(st).isViewer) return;
    st.editor = {
      mode: 'new',
      id: null,
      name: '',
      tagName: st.tags[0]?.tag || '',
      deviceId: st.tags[0]?.deviceId || null,
      operator: '>',
      threshold: '',
      severity: 'high',
      deadband: 0,
      delaySeconds: 0,
      acknowledgeRequired: true,
      enabled: true,
    };
    renderRuleFormSection(pane, st);
    if (!st.tags.length) {
      void refreshTags(pane, st);
    }
    pane.querySelector('[data-rf-name]')?.focus();
  });

  // Rule form interactions (delegated)
  const formWrap = pane.querySelector('[data-p4-rule-form-wrap]');
  formWrap?.addEventListener('click', (e) => {
    if (e.target.closest('[data-p4-rule-cancel]')) {
      st.editor = null;
      st.savingRule = false;
      renderRuleFormSection(pane, st);
    }
  });
  formWrap?.addEventListener('change', (e) => {
    const tagSel = e.target.closest('[data-rf-tag]');
    if (tagSel) {
      renderSelectedTagHint(pane, st, tagSel.value);
    }
  });
  formWrap?.addEventListener('submit', (e) => {
    const form = e.target.closest('[data-p4-rule-form]');
    if (!form) return;
    e.preventDefault();
    void handleRuleSubmit(pane, st, form);
  });

  // Rule list actions (delegated)
  pane.querySelector('[data-p4-rules-list]')?.addEventListener('click', (e) => {
    const toggleBtn = e.target.closest('[data-p4-rule-toggle]');
    if (toggleBtn && !toggleBtn.disabled) {
      void handleRuleToggle(pane, st, toggleBtn.getAttribute('data-p4-rule-toggle'));
      return;
    }
    const editBtn = e.target.closest('[data-p4-rule-edit]');
    if (editBtn && !editBtn.disabled) {
      if (getCurrentAuth(st).isViewer) return;
      const rid = editBtn.getAttribute('data-p4-rule-edit');
      const rule = (st.rules?.items || []).find((r) => r.id === rid);
      if (!rule) return;
      st.editor = {
        mode: 'edit',
        id: rule.id,
        name: rule.name || '',
        tagName: rule.tagName || '',
        deviceId: rule.deviceId || null,
        operator: rule.operator || '>',
        threshold: rule.threshold ?? '',
        severity: String(rule.severity || 'high').toLowerCase(),
        deadband: rule.deadband ?? 0,
        delaySeconds: rule.delaySeconds ?? 0,
        acknowledgeRequired: rule.acknowledgeRequired !== false,
        enabled: Boolean(rule.enabled),
      };
      renderRuleFormSection(pane, st);
      if (!st.tags.length) {
        void refreshTags(pane, st);
      }
      pane.querySelector('[data-rf-name]')?.focus();
      return;
    }
    const delBtn = e.target.closest('[data-p4-rule-del]');
    if (delBtn && !delBtn.disabled) {
      void handleRuleDelete(pane, st, delBtn.getAttribute('data-p4-rule-del'));
    }
  });

  // Rules pager (delegated)
  pane.querySelector('[data-p4-rules-pager]')?.addEventListener('click', (e) => {
    if (e.target.closest('[data-p4-rules-prev]') && st.ruleFilter.page > 1) {
      st.ruleFilter.page -= 1;
      void refreshAll(pane, st, { includeTags: false, silent: false });
      return;
    }
    const totalPages = Math.max(1, Number(st.rules?.totalPages || 1));
    if (e.target.closest('[data-p4-rules-next]') && st.ruleFilter.page < totalPages) {
      st.ruleFilter.page += 1;
      void refreshAll(pane, st, { includeTags: false, silent: false });
    }
  });

  // 1s countdown ticker for SHELVED alarms
  st.countdownTimer = setInterval(() => updateShelveCountdowns(pane, st), 1000);

  // Initial load + start polling
  await refreshAll(pane, st, { includeTags: true, silent: false });
  if (!st.destroyed) {
    schedulePolling(pane, st);
  }
}
